/**
 * Page interaction for the agent (MCP click_element, type_text, press_key, scroll_page).
 *
 * The content script cannot make trusted input, so these dispatch ordinary DOM events the way a
 * browser does for a real user: pointer → mouse → click with coordinates, focus, the native value
 * setter + input/change (works with React/Vue controlled inputs), and keydown/keyup. Every event is
 * put in {@link agentEvents} so Pixmeter's own listeners (inspector click-to-select, measure,
 * shortcuts) let it through to the page. Sites that check `event.isTrusted` will ignore them.
 */
import { isOwnHost } from '../../lib/dom/dom';
import { FOCUSABLE, tabOrder } from '../../lib/dom/tab-order';
import { agentEvents, pageElementAt } from '../core/events';
import { host } from '../core/overlay';
import { buildElementSummary } from './ai-data';
import { elementOf, fail, type Commands } from './command';
import { elementId } from '../sidepanel/bridge.svelte';
import { forceHoverState } from './elements';

const mark = <E extends Event>(e: E): E => (agentEvents.add(e), e);

/** Scroll the element to the middle of the viewport (instantly) and return its centre point. */
function bringIntoView(el: Element): { x: number; y: number } {
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height) return fail('The element has no size on the page (hidden?).');
  const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
  const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
  return { x, y };
}

/** What a real click at (x, y) would hit; the target itself or one of its descendants is fine. */
function topAt(el: Element, x: number, y: number): Element {
  // same hit test as the inspector: skips Pixmeter's own host, overlay nodes, html and body
  const hit = pageElementAt(x, y, host());
  if (!hit || hit === el || el.contains(hit)) return hit ?? el;
  // a label for this control is a real click target too
  if (hit instanceof HTMLLabelElement && hit.control === el) return hit;
  const desc = hit.tagName.toLowerCase() + (hit.id ? `#${hit.id}` : '');
  return fail(`The element is covered by <${desc}> at its centre; close that first or click it.`);
}

const pointer = (type: string, x: number, y: number, buttons: number, bubbles = true) =>
  mark(
    new PointerEvent(type, {
      bubbles,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
      button: 0,
      buttons,
    }),
  );
const mouse = (type: string, x: number, y: number, buttons: number, detail = 1, bubbles = true) =>
  mark(
    new MouseEvent(type, {
      bubbles,
      cancelable: true,
      composed: true,
      clientX: x,
      clientY: y,
      button: 0,
      buttons,
      detail,
      view: window,
    }),
  );

/** The full sequence a browser fires for one left click. */
export function clickAt(target: Element, x: number, y: number, double = false): void {
  target.dispatchEvent(pointer('pointerover', x, y, 0));
  target.dispatchEvent(mouse('mouseover', x, y, 0));
  target.dispatchEvent(pointer('pointermove', x, y, 0));
  target.dispatchEvent(mouse('mousemove', x, y, 0));
  for (let n = 1; n <= (double ? 2 : 1); n++) {
    target.dispatchEvent(pointer('pointerdown', x, y, 1));
    if (target.dispatchEvent(mouse('mousedown', x, y, 1, n))) {
      const f = target.closest(FOCUSABLE);
      if (f instanceof HTMLElement) f.focus({ preventScroll: true });
    }
    target.dispatchEvent(pointer('pointerup', x, y, 0));
    target.dispatchEvent(mouse('mouseup', x, y, 0, n));
    // a dispatched click runs the default action too: links navigate, checkboxes toggle, forms submit
    target.dispatchEvent(mouse('click', x, y, 0, n));
  }
  if (double) target.dispatchEvent(mouse('dblclick', x, y, 0, 2));
}

/** The element the agent last hovered, so the next hover (or an un-hover) can leave it first. */
let hovered: Element | null = null;

/** The chain from the root down to `el`: `*enter` events go to each of them, outermost first. */
const chain = (el: Element): Element[] => {
  const out: Element[] = [];
  for (let n: Element | null = el; n; n = n.parentElement) out.unshift(n);
  return out;
};

/** What a browser fires when the pointer moves onto `target` (over → enter → move). */
export function pointerEnter(target: Element, x: number, y: number): void {
  target.dispatchEvent(pointer('pointerover', x, y, 0));
  target.dispatchEvent(mouse('mouseover', x, y, 0, 0));
  for (const n of chain(target)) {
    n.dispatchEvent(pointer('pointerenter', x, y, 0, false));
    n.dispatchEvent(mouse('mouseenter', x, y, 0, 0, false));
  }
  target.dispatchEvent(pointer('pointermove', x, y, 0));
  target.dispatchEvent(mouse('mousemove', x, y, 0, 0));
}

/** …and when it leaves (out → leave), innermost first. */
export function pointerLeave(target: Element, x: number, y: number): void {
  target.dispatchEvent(pointer('pointerout', x, y, 0));
  target.dispatchEvent(mouse('mouseout', x, y, 0, 0));
  for (const n of chain(target).reverse()) {
    n.dispatchEvent(pointer('pointerleave', x, y, 0, false));
    n.dispatchEvent(mouse('mouseleave', x, y, 0, 0, false));
  }
}

// ---------------------------------------------------------------- drag

const frameWait = () => new Promise<void>((r) => setTimeout(r, 16));

type DragData = { dataTransfer?: DataTransfer | null };
const dragEvent = (type: string, x: number, y: number, dt: DataTransfer | null) => {
  const init = {
    bubbles: true,
    cancelable: true,
    composed: true,
    clientX: x,
    clientY: y,
    view: window,
  };
  if (typeof DragEvent === 'function')
    return mark(new DragEvent(type, { ...init, dataTransfer: dt }));
  const e = mark(new MouseEvent(type, init));
  (e as Event & DragData).dataTransfer = dt;
  return e;
};

/** The nearest `draggable="true"` element from the press point up, if any. */
const draggableFrom = (el: Element): HTMLElement | null =>
  el.closest<HTMLElement>(
    '[draggable="true"],img:not([draggable="false"]),a[href]:not([draggable="false"])',
  );

/** Where the pointer is `i` of `steps` of the way from a to b. */
const lerp = (
  a: { x: number; y: number },
  b: { x: number; y: number },
  i: number,
  steps: number,
) => ({
  x: a.x + ((b.x - a.x) * i) / steps,
  y: a.y + ((b.y - a.y) * i) / steps,
});

/**
 * Press on `src`, move to `end` in `steps` moves, release. A page that makes the element draggable
 * (HTML5) gets dragstart → drag / dragenter / dragover → drop → dragend; anything else gets the
 * pointer and mouse events that sliders, resizers and sortable lists listen for.
 */
export async function dragFromTo(
  src: Element,
  start: { x: number; y: number },
  end: { x: number; y: number },
  steps: number,
): Promise<{ mode: 'html5' | 'pointer'; accepted: boolean | null; endedOn: Element }> {
  const under = (p: { x: number; y: number }) => pageElementAt(p.x, p.y, host()) ?? src;
  src.dispatchEvent(pointer('pointerover', start.x, start.y, 0));
  src.dispatchEvent(mouse('mouseover', start.x, start.y, 0));
  src.dispatchEvent(pointer('pointerdown', start.x, start.y, 1));
  if (src.dispatchEvent(mouse('mousedown', start.x, start.y, 1))) {
    const f = src.closest(FOCUSABLE);
    if (f instanceof HTMLElement) f.focus({ preventScroll: true });
  }
  const drag = draggableFrom(src);
  const dt = drag && typeof DataTransfer === 'function' ? new DataTransfer() : null;
  if (drag && drag.dispatchEvent(dragEvent('dragstart', start.x, start.y, dt))) {
    // HTML5 drag: the browser stops sending mouse moves and sends drag events instead
    let accepted = false;
    let over: Element = src;
    for (let i = 1; i <= steps; i++) {
      const p = lerp(start, end, i, steps);
      const t = under(p);
      if (t !== over) {
        t.dispatchEvent(dragEvent('dragenter', p.x, p.y, dt));
        over.dispatchEvent(dragEvent('dragleave', p.x, p.y, dt));
        over = t;
      }
      drag.dispatchEvent(dragEvent('drag', p.x, p.y, dt));
      // a drop target says yes by cancelling dragover
      accepted = !over.dispatchEvent(dragEvent('dragover', p.x, p.y, dt));
      await frameWait();
    }
    if (accepted) over.dispatchEvent(dragEvent('drop', end.x, end.y, dt));
    drag.dispatchEvent(dragEvent('dragend', end.x, end.y, dt));
    return { mode: 'html5', accepted, endedOn: over };
  }
  let over: Element = src;
  for (let i = 1; i <= steps; i++) {
    const p = lerp(start, end, i, steps);
    over = under(p);
    over.dispatchEvent(pointer('pointermove', p.x, p.y, 1));
    over.dispatchEvent(mouse('mousemove', p.x, p.y, 1, 0));
    await frameWait();
  }
  over.dispatchEvent(pointer('pointerup', end.x, end.y, 0));
  over.dispatchEvent(mouse('mouseup', end.x, end.y, 0));
  return { mode: 'pointer', accepted: null, endedOn: over };
}

const isTextInput = (el: Element): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLInputElement &&
    ![
      'checkbox',
      'radio',
      'button',
      'submit',
      'reset',
      'file',
      'image',
      'range',
      'color',
      'hidden',
    ].includes(el.type));

/** Set a form value the way typing does, through the prototype setter (frameworks hook the instance one). */
function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const proto = Object.getPrototypeOf(el) as object;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

const KEY_CODES: Record<string, string> = {
  Enter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ' ': 'Space',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
};
/** KeyboardEvent.code for a key name: letters → KeyA, digits → Digit1, named keys as is. */
const codeOf = (key: string) =>
  KEY_CODES[key] ??
  (/^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : key);

/** keydown → (Enter submits the form, Tab moves focus) → keyup, on the focused element. */
export function pressKey(
  target: Element,
  key: string,
  mods: { shift?: boolean; ctrl?: boolean; alt?: boolean; meta?: boolean } = {},
): void {
  const init: KeyboardEventInit = {
    key,
    code: codeOf(key),
    bubbles: true,
    cancelable: true,
    composed: true,
    shiftKey: !!mods.shift,
    ctrlKey: !!mods.ctrl,
    altKey: !!mods.alt,
    metaKey: !!mods.meta,
  };
  const go = target.dispatchEvent(mark(new KeyboardEvent('keydown', init)));
  if (go && !mods.ctrl && !mods.meta && !mods.alt) {
    if (key === 'Enter' && target instanceof HTMLInputElement && target.form) {
      // implicit submission, as a browser does for Enter in a text field
      const submit = target.form.querySelector<HTMLElement>('[type=submit],button:not([type])');
      if (submit) {
        const r = submit.getBoundingClientRect();
        clickAt(submit, r.left + r.width / 2, r.top + r.height / 2);
      } else target.form.requestSubmit();
    } else if (key === 'Tab') moveFocus(target, mods.shift ? -1 : 1);
  }
  target.dispatchEvent(mark(new KeyboardEvent('keyup', init)));
}

function moveFocus(from: Element, step: 1 | -1): void {
  const all = tabOrder(document, isOwnHost);
  const i = all.indexOf(from as HTMLElement);
  all.at((i + step + all.length) % all.length)?.focus();
}

/** Type into a field, one key per character (keydown / beforeinput / input / keyup), then change. */
function typeInto(el: Element, text: string, clear: boolean): void {
  if (el instanceof HTMLSelectElement) {
    const opt = [...el.options].find((o) => o.value === text || o.text.trim() === text.trim());
    if (!opt) return fail(`No option "${text.slice(0, 80)}" in this <select>.`);
    setNativeValue(el, opt.value);
    el.dispatchEvent(mark(new Event('input', { bubbles: true, composed: true })));
    el.dispatchEvent(mark(new Event('change', { bubbles: true })));
    return;
  }
  const editable = el instanceof HTMLElement && el.isContentEditable;
  if (!isTextInput(el) && !editable)
    return fail('type_text needs an <input>, <textarea>, <select> or contenteditable element.');
  if ((el as HTMLInputElement).disabled || (el as HTMLInputElement).readOnly)
    return fail('The field is disabled or read-only.');
  (el as HTMLElement).focus({ preventScroll: true });
  if (isTextInput(el)) {
    let value = clear ? '' : el.value;
    if (clear && el.value) {
      setNativeValue(el, '');
      el.dispatchEvent(
        mark(
          new InputEvent('input', {
            bubbles: true,
            composed: true,
            inputType: 'deleteContentBackward',
          }),
        ),
      );
    }
    for (const ch of text) {
      const init = { key: ch, code: codeOf(ch), bubbles: true, cancelable: true, composed: true };
      if (!el.dispatchEvent(mark(new KeyboardEvent('keydown', init)))) continue;
      el.dispatchEvent(
        mark(
          new InputEvent('beforeinput', {
            bubbles: true,
            cancelable: true,
            composed: true,
            inputType: 'insertText',
            data: ch,
          }),
        ),
      );
      value += ch;
      setNativeValue(el, value);
      el.dispatchEvent(
        mark(
          new InputEvent('input', {
            bubbles: true,
            composed: true,
            inputType: 'insertText',
            data: ch,
          }),
        ),
      );
      el.dispatchEvent(mark(new KeyboardEvent('keyup', init)));
    }
    el.dispatchEvent(mark(new Event('change', { bubbles: true })));
    return;
  }
  // contenteditable: execCommand keeps the editor's own undo and input events
  if (clear) document.execCommand('selectAll');
  else {
    const sel = getSelection();
    sel?.selectAllChildren(el);
    sel?.collapseToEnd();
  }
  if (!document.execCommand('insertText', false, text)) {
    el.append(text);
    el.dispatchEvent(
      mark(
        new InputEvent('input', {
          bubbles: true,
          composed: true,
          inputType: 'insertText',
          data: text,
        }),
      ),
    );
  }
}

const summary = (el: Element) => buildElementSummary(el, elementId);
const valueOf = (el: Element) =>
  el instanceof HTMLInputElement ||
  el instanceof HTMLTextAreaElement ||
  el instanceof HTMLSelectElement
    ? el.value
    : (el.textContent ?? '').slice(0, 500);

export const interactCommands: Commands = {
  click_element({ elementId: id, double }) {
    const el = elementOf(id);
    if ((el as HTMLButtonElement).disabled) return fail('The element is disabled.');
    const { x, y } = bringIntoView(el);
    const target = topAt(el, x, y);
    const before = location.href;
    // run after this answer is on its way: a click that navigates would otherwise lose the reply
    setTimeout(() => clickAt(target, x, y, double), 0);
    return {
      success: true,
      clicked: summary(el),
      note: 'The page may navigate or change after a click. If a later command says Pixmeter is not active, the page navigated: call list_tabs.',
      url: before,
    };
  },
  hover_element({ elementId: id, hover }) {
    const el = elementOf(id);
    if (hovered?.isConnected && hovered !== el) {
      const r = hovered.getBoundingClientRect();
      pointerLeave(hovered, r.left + r.width / 2, r.top + r.height / 2);
    }
    hovered = null;
    if (!hover) {
      const r = el.getBoundingClientRect();
      pointerLeave(el, r.left + r.width / 2, r.top + r.height / 2);
      forceHoverState(el, null);
      return { success: true, hover: false, target: summary(el) };
    }
    const { x, y } = bringIntoView(el);
    const target = pageElementAt(x, y, host()) ?? el;
    pointerEnter(target, x, y);
    hovered = target;
    forceHoverState(el, ':hover');
    return {
      success: true,
      hover: true,
      at: { x: Math.round(x), y: Math.round(y) },
      target: summary(el),
      note:
        "Pointer events were sent (mouseover, mouseenter, mousemove) so JS menus and tooltips can open, and the element's :hover CSS is forced. " +
        'Pages cannot be made to see a real mouse, so a site that checks event.isTrusted will not react. ' +
        'Call hover_element with hover: false to leave. Measure or screenshot now.',
    };
  },
  async drag_element({ elementId: id, toElementId, to, steps }) {
    const el = elementOf(id);
    const start = bringIntoView(el);
    const src = topAt(el, start.x, start.y);
    let end: { x: number; y: number };
    if (toElementId) {
      const r = elementOf(toElementId).getBoundingClientRect();
      end = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      if (!r.width || !r.height) return fail('The target has no size on the page (hidden?).');
    } else end = to!;
    if (end.x < 0 || end.y < 0 || end.x > innerWidth || end.y > innerHeight)
      return fail(
        `The end point (${Math.round(end.x)}, ${Math.round(end.y)}) is outside the viewport (${innerWidth}×${innerHeight}); scroll_into_view the target first.`,
      );
    const r = await dragFromTo(src, start, end, steps);
    return {
      success: true,
      mode: r.mode,
      from: { x: Math.round(start.x), y: Math.round(start.y) },
      to: { x: Math.round(end.x), y: Math.round(end.y) },
      ...(r.accepted !== null && { dropAccepted: r.accepted }),
      endedOn: summary(r.endedOn),
      note:
        'Events were sent like a real drag. A library that checks event.isTrusted ignores them. ' +
        (r.mode === 'html5'
          ? 'dropAccepted is false when no element under the end point accepted the drop (dragover not cancelled).'
          : 'The page reacts only if it listens for pointer or mouse events; check the result with a screenshot or get_element_details.'),
    };
  },
  type_text({ elementId: id, text, clear, submit }) {
    const el = elementOf(id);
    bringIntoView(el);
    typeInto(el, text, clear !== false); // the protocol defaults clear to true
    const value = valueOf(el);
    if (submit) setTimeout(() => pressKey(el, 'Enter'), 0);
    return { success: true, value, submitted: !!submit };
  },
  press_key({ key, elementId: id, shift, ctrl, alt, meta }) {
    const el = id ? elementOf(id) : (document.activeElement ?? document.body);
    if (id) (el as HTMLElement).focus?.({ preventScroll: true });
    setTimeout(() => pressKey(el, key, { shift, ctrl, alt, meta }), 0);
    return { success: true, target: summary(el) };
  },
  scroll_page({ elementId: id, deltaX, deltaY, to }) {
    if (id) {
      bringIntoView(elementOf(id));
    } else if (to) {
      scrollTo({
        top: to === 'top' ? 0 : document.documentElement.scrollHeight,
        behavior: 'instant',
      });
    } else {
      scrollBy({ left: deltaX ?? 0, top: deltaY ?? 0, behavior: 'instant' });
    }
    return {
      success: true,
      scrollX: Math.round(scrollX),
      scrollY: Math.round(scrollY),
      scrollHeight: document.documentElement.scrollHeight,
      viewportHeight: innerHeight,
    };
  },
};
