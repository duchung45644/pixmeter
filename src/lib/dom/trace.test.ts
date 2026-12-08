import { afterEach, expect, it } from 'vitest';
import { refind, traceOf } from './selector';

afterEach(() => document.body.replaceChildren());

it('re-finds an element by its place after the page re-rendered', () => {
  document.body.innerHTML = '<main id="app"><ul><li>One</li><li>Two</li></ul></main>';
  const t = traceOf(document.querySelectorAll('li')[1]!);
  expect(t.path).toBe('#app > ul:nth-of-type(1) > li:nth-of-type(2)');
  document.body.innerHTML = '<main id="app"><ul><li>One</li><li>Two</li></ul></main>'; // HMR
  expect(refind(t)).toBe(document.querySelectorAll('li')[1]);
});

it('does not hand the id to a different element in that place', () => {
  document.body.innerHTML = '<div data-testid="tabs"><a>Summary</a></div>';
  const t = traceOf(document.querySelector('a')!);
  expect(t.path).toBe('[data-testid="tabs"] > a:nth-of-type(1)');
  document.body.innerHTML = '<div data-testid="tabs"><a>Details</a></div>';
  expect(refind(t)).toBeNull(); // other text
  document.body.innerHTML = '<div data-testid="tabs"><b>Summary</b></div>';
  expect(refind(t)).toBeNull(); // other tag
});
