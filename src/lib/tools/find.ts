import type { i18n } from '#i18n';
import { isShown, queryAllDeep, isOwnHost } from '../dom/dom';

/** Port of findElement (legacy-src/content.js:38503): document, then each open shadow root. */
export function findAll(
  selector: string,
  isVisible: (el: Element) => boolean,
): { found: Element[]; hidden: number } {
  if (!selector.trim()) return { found: [], hidden: 0 };
  let all: Element[];
  try {
    all = queryAllDeep(document, selector, isOwnHost);
  } catch {
    return { found: [], hidden: 0 }; // invalid selector: silent (Review Focus 4)
  }
  const found = all.filter(isVisible);
  return { found, hidden: all.length - found.length };
}

/** Port of isElementVisible (legacy-src/content.js:44420). */
export const isVisible = (el: Element): boolean => isShown(el);

/** Port of updateFindTitle (legacy-src/content.js:38901). */
export function findTitle(index: number, count: number, hidden: number, t: typeof i18n.t): string {
  let s = count > 0 ? `${index + 1}/${count}` : hidden > 0 ? '0' : t('find.title');
  if (hidden > 0) s += ` (${t('find.hidden', [String(hidden)])})`;
  return s;
}
