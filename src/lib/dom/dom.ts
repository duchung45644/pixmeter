export const SKIP_TAGS = ['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE'];

const skip = (n: Element, isOwn: (n: Element) => boolean) =>
  SKIP_TAGS.includes(n.tagName) || isOwn(n);

/** Port of isElementStillRendered (legacy-src/content.js:44391): connected with a non-empty box. */
export function isRendered(el: Element): boolean {
  if (!el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}

/** Clipped down to nothing: the usual screen-reader-only pattern. */
const CLIPPED_AWAY = /inset\(50%|rect\(0(px)?,? ?0(px)?,? ?0(px)?,? ?0(px)?\)/;

/**
 * Shown on the page: rendered with a box (so no hidden ancestor) and not hidden by its own
 * display, visibility or opacity. `strict` also drops boxes under 2×2 px and screen-reader-only
 * copies clipped to nothing. One rule for the Find tool, the side panel highlights and the agent.
 */
export function isShown(el: Element, { strict = false } = {}): boolean {
  if (!isRendered(el)) return false;
  const s = getComputedStyle(el);
  if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0)
    return false;
  if (!strict) return true;
  const r = el.getBoundingClientRect();
  return r.width >= 2 && r.height >= 2 && !CLIPPED_AWAY.test(s.clipPath || s.clip || '');
}

/** Puts an attribute back to a saved value; null removes it. */
export const restoreAttr = (el: Element, name: string, v: string | null) =>
  v === null ? el.removeAttribute(name) : el.setAttribute(name, v);

/** Stops below body: null when the parent is body/html (legacy selectParent :46993). */
export function parentOf(el: Element): Element | null {
  const p = el.parentElement;
  return !p || p === document.body || p === document.documentElement ? null : p;
}

/** Port of bdFirstRealChild, also skipping non-visual tags. */
export function firstChildOf(el: Element, isOwn: (n: Element) => boolean): Element | null {
  return [...el.children].find((n) => !skip(n, isOwn)) ?? null;
}

/** Port of selectSibling (legacy-src/content.js:47136). */
export function siblingOf(
  el: Element,
  dir: -1 | 1,
  isOwn: (n: Element) => boolean,
): Element | null {
  let n: Element | null = el;
  do n = dir < 0 ? n.previousElementSibling : n.nextElementSibling;
  while (n && skip(n, isOwn));
  return n;
}

/** Matches of `sel` in root, then in each open shadow root under it (tree order). */
export const queryAllDeep = (root: ParentNode, sel: string, isOwn: (el: Element) => boolean) =>
  [root, ...shadowRoots(root, isOwn)].flatMap((r) => [...r.querySelectorAll(sel)]);

/** Every open shadow root under root, nested, in tree order, skipping our own hosts (port of legacy oe(), content.js:1548). */
/** Our own UI hosts (`pixmeter-ui`, `pixmeter-capture`, `pixmeter-cover`): skipped by every page scan. */
export const isOwnHost = (el: Element): boolean => el.localName.startsWith('pixmeter-');

export function shadowRoots(
  root: ParentNode,
  isOwn: (el: Element) => boolean,
  depth = 0,
): ShadowRoot[] {
  if (depth > 32) return [];
  return [...root.querySelectorAll('*')].flatMap((el) =>
    el.shadowRoot && !isOwn(el)
      ? [el.shadowRoot, ...shadowRoots(el.shadowRoot, isOwn, depth + 1)]
      : [],
  );
}
