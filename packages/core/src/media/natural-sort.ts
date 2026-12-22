const CHUNK_PATTERN = /(\d+|\D+)/g;
const DIGITS_ONLY = /^\d+$/;

function splitChunks(value: string): string[] {
  return value.match(CHUNK_PATTERN) ?? [];
}

/**
 * Deterministic, locale-independent natural comparator for filenames.
 * Uses BigInt for digit runs so arbitrarily long numeric prefixes never overflow.
 */
export function naturalCompare(a: string, b: string): number {
  if (a === b) return 0;

  const chunksA = splitChunks(a);
  const chunksB = splitChunks(b);
  const limit = Math.min(chunksA.length, chunksB.length);

  for (let i = 0; i < limit; i++) {
    const partA = chunksA[i];
    const partB = chunksB[i];
    if (partA === partB) continue;

    const aIsDigits = DIGITS_ONLY.test(partA);
    const bIsDigits = DIGITS_ONLY.test(partB);

    if (aIsDigits && bIsDigits) {
      const numA = BigInt(partA);
      const numB = BigInt(partB);
      if (numA !== numB) {
        return numA < numB ? -1 : 1;
      }
      continue;
    }

    const lowerA = partA.toLowerCase();
    const lowerB = partB.toLowerCase();
    if (lowerA !== lowerB) {
      return lowerA < lowerB ? -1 : 1;
    }
  }

  if (chunksA.length !== chunksB.length) {
    return chunksA.length < chunksB.length ? -1 : 1;
  }

  return a < b ? -1 : a > b ? 1 : 0;
}
