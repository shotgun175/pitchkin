// Splits a suite of tests into parts that run side by side on GitHub (vitest run --shard=2/3). Vitest itself
// gives every part the same number of files, and the slow ones may all be in one. The size of a file says
// roughly how long it takes, and unlike a list of times nobody has to keep it.

/**
 * Returns the files of one part. The largest file goes first, and each one to the part that is smallest so
 * far. Every part is worked out in a job of its own, so the answer rests on nothing but names and sizes.
 *
 * @template {{ name: string, size: number }} T
 * @param {readonly T[]} files All files, each with a name of its own.
 * @param {number} index Which part, from 1.
 * @param {number} count How many parts there are.
 * @returns {T[]} Its files, the largest first.
 */
export function partOf(files, index, count) {
  const parts = Array.from({ length: Math.max(0, count) }, () => ({
    size: 0,
    files: /** @type {T[]} */ ([]),
  }));
  const wanted = parts[index - 1];
  if (wanted === undefined) throw new Error(`there is no part ${index} of ${count}`);
  for (const file of files.toSorted((a, b) => b.size - a.size || (a.name < b.name ? -1 : 1))) {
    const smallest = parts.reduce((least, part) => (part.size < least.size ? part : least));
    smallest.size += file.size;
    smallest.files.push(file);
  }
  return wanted.files;
}
