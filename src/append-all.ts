/**
 * Appends every item, one push at a time (issue 297). Never
 * `target.push(...items)` for a list whose length the input decides: a
 * spread passes each item as its own argument, a call can take only so many
 * (about 125,000 on Node 22), and past that it throws "Maximum call stack
 * size exceeded". A gate section is such a list: a gate that could not run
 * prints its stderr into it one line per line, and --verbose prints every
 * finding. So are the gate runner's notes and proposals, one per file.
 */
export function appendAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) {
    target.push(item);
  }
}
