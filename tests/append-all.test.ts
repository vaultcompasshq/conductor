// appendAll (src/append-all.ts), called directly.
//
// The suites for issue 297 (tests/large-gate-section.test.ts and
// tests/large-pipeline-spreads.test.ts) reach it through a whole run. These
// call it alone, and cover the one call no caller makes today: the same array
// as both the target and the items. A loop over the items' iterator never
// ends there, since every push gives the iterator one more item to visit.
//
// The same-array tests use a list whose push throws once the list is longer
// than a bound no correct result reaches, so that a loop that does not end
// fails the test in a few steps instead of filling the heap.

import { describe, expect, it } from '@jest/globals';

import { appendAll } from '../src/append-all.js';

/** An array whose push throws once it would hold more than `bound` items. */
function boundedList<T>(items: readonly T[], bound: number): T[] {
  class Bounded extends Array<T> {
    override push(...added: T[]): number {
      if (this.length + added.length > bound) {
        throw new Error(`push past the bound of ${bound} items: the loop did not end`);
      }
      return super.push(...added);
    }
  }
  const list = new Bounded();
  for (const item of items) {
    list.push(item);
  }
  return list;
}

describe('appendAll', () => {
  it('appends every item in order and leaves the items as they were', () => {
    const target = ['a'];
    const items = ['b', 'c'];
    appendAll(target, items);
    expect(target).toEqual(['a', 'b', 'c']);
    expect(items).toEqual(['b', 'c']);
  });

  it('appends 200,000 items, past what one push call can take as arguments', () => {
    const items = Array.from({ length: 200_000 }, (_, index) => index);
    const target: number[] = [-1];
    appendAll(target, items);
    expect(target).toHaveLength(200_001);
    expect(target[0]).toBe(-1);
    expect(target[200_000]).toBe(199_999);
  });

  it('the same array as the target and the items: ends, and gives the list twice', () => {
    const list = boundedList(['a', 'b', 'c'], 6);
    appendAll(list, list);
    expect(Array.from(list)).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
  });

  it('the same empty array as the target and the items: ends, and stays empty', () => {
    const list = boundedList<string>([], 0);
    appendAll(list, list);
    expect(Array.from(list)).toEqual([]);
  });
});
