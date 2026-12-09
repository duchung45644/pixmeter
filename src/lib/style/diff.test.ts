import { expect, it } from 'vitest';
import { diffStyles, fromMap } from './diff';

it('diffStyles keeps order, treats a missing value as empty and stops at the limit', () => {
  const a = fromMap({ color: 'red', margin: '0px', gap: '4px' });
  const b = fromMap({ color: 'blue', margin: '0px', width: '10px' });
  expect(diffStyles(a, b, ['color', 'margin', 'gap', 'width'])).toEqual({
    differences: [
      { property: 'color', a: 'red', b: 'blue' },
      { property: 'gap', a: '4px', b: '' },
      { property: 'width', a: '', b: '10px' },
    ],
    truncated: false,
  });
  expect(diffStyles(a, b, ['color', 'gap', 'width'], 1)).toMatchObject({ truncated: true });
});
