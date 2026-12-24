/**
 * Appends every item, one push at a time (issue 297). Never
 * `target.push(...items)` for a list whose length the input decides: a
 * spread passes each item as its own argument, a call can take only so many
 * (about 125,000 on Node 22), and past that it throws "Maximum call stack
 * size exceeded". A gate section is such a list: a gate that could not run
 * prints its stderr into it one line per line, and --verbose prints every
 * finding. So are the gate runner's notes and proposals, one per file. The
 * length is read once, before the first push, so that a call with the same
 * array as both arguments ends, and doubles the list as a spread would.
 */
export function appendAll<T>(target: T[], items: readonly T[]): void {
  const count = items.length;
  for (let index = 0; index < count; index += 1) {
    target.push(items[index]);
  }
}
