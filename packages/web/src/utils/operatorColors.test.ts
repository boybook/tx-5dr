import { describe, expect, it } from 'vitest';
import { OPERATOR_PALETTE, assignOperatorColorIndexes } from './operatorColors';

describe('assignOperatorColorIndexes', () => {
  it('keeps known operators and gives new ones the first colour not shown', () => {
    const { indexes, next, changed } = assignOperatorColorIndexes(['b', 'c'], { a: 0, b: 1 });
    expect(changed).toBe(true);
    expect(indexes.get('b')).toBe(1);
    // `a` is not shown here, so its colour is free for `c`.
    expect(indexes.get('c')).toBe(0);
    expect(next).toEqual({ a: 0, b: 1, c: 0 });
  });

  it('changes nothing for operators already assigned', () => {
    const { changed } = assignOperatorColorIndexes(['a', 'b'], { a: 3, b: 5 });
    expect(changed).toBe(false);
  });

  it('reuses colours once every one is taken', () => {
    const ids = Array.from({ length: OPERATOR_PALETTE.length + 1 }, (_, index) => `op-${index}`);
    const { indexes } = assignOperatorColorIndexes(ids, {});
    expect(new Set(ids.slice(0, OPERATOR_PALETTE.length).map(id => indexes.get(id))).size).toBe(OPERATOR_PALETTE.length);
    expect(indexes.get(ids[ids.length - 1])).toBeLessThan(OPERATOR_PALETTE.length);
  });
});
