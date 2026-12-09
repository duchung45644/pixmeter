/** Element ids and selectors shared by the side panel bridge (port of content.js:15151–15360). */

/** Per-install attribute, so two copies of the extension never read each other's ids (2.17). */
export const ID_ATTR = (extId: string): string => `data-sr-id-${extId}`;

export const generateId = (rand: () => number = Math.random): string =>
  `v-${rand().toString(36).substring(2, 11)}`;

export function ensureElementId(
  el: Element,
  attr: string,
  map: Map<string, WeakRef<Element>>,
): string {
  let id = el.getAttribute(attr);
  if (!id) {
    id = generateId();
    el.setAttribute(attr, id);
  }
  if (map.get(id)?.deref() !== el) map.set(id, new WeakRef(el));
  return id;
}

function queryDeep(root: ParentNode, sel: string): Element | null {
  const hit = root.querySelector(sel);
  if (hit) return hit;
  for (const el of root.querySelectorAll('*')) {
    const found = el.shadowRoot && queryDeep(el.shadowRoot, sel);
    if (found) return found;
  }
  return null;
}

/** Map first; then the attribute, through open shadow roots (the page may have re-rendered). */
export function resolveElementById(
  id: string,
  attr: string,
  map: Map<string, WeakRef<Element>>,
  root: ParentNode = document,
): Element | null {
  const el = map.get(id)?.deref();
  if (el?.isConnected) return el;
  const found = queryDeep(root, `[${attr}="${CSS.escape(id)}"]`);
  if (found) map.set(id, new WeakRef(found));
  else map.delete(id);
  return found;
}

// ---------------------------------------------------------------- re-finding after a re-render

/** Where an element sat, to find its replacement after the page re-rendered (HMR, React keys). */
export interface ElementTrace {
  /** `#id` / `[data-testid]` anchor, then `tag:nth-of-type(n)` steps; null when not in a document. */
  path: string | null;
  tag: string;
  /** Start of its text, when short enough to be a reliable check. */
  text: string;
}

const STABLE_ID = /^[A-Za-z][\w-]*$/;
const TEST_ATTRS = ['data-testid', 'data-test-id', 'data-test', 'data-qa'];
const TRACE_TEXT_MAX = 60;

const textOf = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ').trim();

export function traceOf(el: Element): ElementTrace {
  const steps: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== document.documentElement) {
    if (
      cur.id &&
      STABLE_ID.test(cur.id) &&
      cur.ownerDocument.querySelectorAll(`#${CSS.escape(cur.id)}`).length === 1
    ) {
      steps.unshift(`#${CSS.escape(cur.id)}`);
      break;
    }
    const test = TEST_ATTRS.find((a) => cur!.hasAttribute(a));
    if (test) {
      const sel = `[${test}="${CSS.escape(cur.getAttribute(test)!)}"]`;
      if (cur.ownerDocument.querySelectorAll(sel).length === 1) {
        steps.unshift(sel);
        break;
      }
    }
    const parent: Element | null = cur.parentElement;
    if (!parent) {
      // inside a shadow root: the path cannot cross it
      if (cur.getRootNode() !== cur.ownerDocument)
        return { path: null, tag: el.localName, text: '' };
      break;
    }
    const tag = cur.localName;
    let n = 1;
    for (let s = cur.previousElementSibling; s; s = s.previousElementSibling)
      if (s.localName === tag) n++;
    steps.unshift(`${CSS.escape(tag)}:nth-of-type(${n})`);
    cur = parent;
  }
  if (cur === document.documentElement) steps.unshift(':root');
  const text = textOf(el);
  return {
    path: steps.join(' > '),
    tag: el.localName,
    text: text.length <= TRACE_TEXT_MAX ? text : '',
  };
}

/** The element now at `t`'s place, when it has the same tag (and the same short text). */
export function refind(t: ElementTrace, root: ParentNode = document): Element | null {
  if (!t.path) return null;
  let el: Element | null;
  try {
    el = root.querySelector(t.path);
  } catch {
    return null;
  }
  if (!el || el.localName !== t.tag) return null;
  if (t.text && textOf(el) !== t.text) return null;
  return el;
}

export const classes = (el: Element): string[] =>
  typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean) : [];

/** Port of getDisplaySelector: `tag#id.class1.class2`. */
export function displaySelector(el: Element): string {
  let s = el.tagName.toLowerCase();
  if (el.id) s += `#${el.id}`;
  const c = classes(el);
  return c.length ? `${s}.${c.join('.')}` : s;
}

export const STATE_CLASSES = [
  'active',
  'disabled',
  'hidden',
  'visible',
  'open',
  'closed',
  'selected',
  'hover',
  'focus',
];
const SIMPLE_ID = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;

/** Port of getUniquePath: shortest selector unique in the element's own root (2.18). */
export function uniquePath(el: Element): string {
  const node = el.getRootNode() as Document | ShadowRoot;
  const root: Document | ShadowRoot = 'querySelectorAll' in node ? node : document;
  const isDoc = root === document;
  const count = (sel: string) => root.querySelectorAll(sel).length;
  if (el.id && SIMPLE_ID.test(el.id) && root.getElementById?.(el.id) === el) return `#${el.id}`;
  const stable = classes(el)
    .filter((c) => !STATE_CLASSES.includes(c))
    .map((c) => CSS.escape(c));
  if (stable.length && count(`.${stable.join('.')}`) === 1) return `.${stable.join('.')}`;
  const tag = el.tagName.toLowerCase();
  const all = classes(el).map((c) => CSS.escape(c));
  if (all.length && count(`${tag}.${all.join('.')}`) === 1) return `${tag}.${all.join('.')}`;

  const parts: string[] = [];
  for (
    let u: Element | null = el;
    u && !(isDoc && (u === document.body || u === document.documentElement));
    u = u.parentElement
  ) {
    if (u.id && SIMPLE_ID.test(u.id) && count(`#${CSS.escape(u.id)}`) === 1) {
      parts.unshift(`#${u.id}`);
      break;
    }
    let part = u.tagName.toLowerCase();
    const c = classes(u).map((x) => CSS.escape(x));
    if (c.length) part += `.${c.join('.')}`;
    const siblings = [
      ...(((u.parentElement ?? u.parentNode) as ParentNode | null)?.children ?? []),
    ];
    if (siblings.length > 1) part += `:nth-child(${siblings.indexOf(u) + 1})`;
    parts.unshift(part);
  }
  return parts.join(' > ');
}

/** Unique paths of the shadow hosts around `el`, outermost first. */
export function shadowHostPath(el: Element): string[] {
  const out: string[] = [];
  for (let n = el.getRootNode() as Node; n instanceof ShadowRoot; n = n.host.getRootNode())
    out.unshift(uniquePath(n.host));
  return out;
}

/** Port of getFullPath: shadow hosts joined with ` >>> `. */
export function fullPath(el: Element): string {
  return [...shadowHostPath(el), uniquePath(el)].join(' >>> ');
}
