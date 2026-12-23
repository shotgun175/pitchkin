// The oracle (spec 12.3, T7): a second implementation of the rounding rule, written only from the
// rule text of spec 7.7 and slow on purpose. It shares no code with src/, so one mistake in the
// engine and the same mistake here are unlikely to coincide.

/** The split inputs the engine skeleton computes. */
export type OracleSplit =
  | { readonly m: 'equal'; readonly in: { readonly seats: readonly string[] } }
  | { readonly m: 'shares'; readonly in: Readonly<Record<string, number>> };

/** FNV-1a 32-bit over a UUID's 16 bytes, in BigInt arithmetic modulo 2^32. */
export function oracleHash(id: string): bigint {
  const hex = id.split('-').join('');
  let hash = 2166136261n;
  for (let at = 0; at < hex.length; at += 2) {
    hash ^= BigInt(Number.parseInt(hex.slice(at, at + 2), 16));
    hash = (hash * 16777619n) % 4294967296n;
  }
  return hash;
}

/** Says whether a/b is larger than c/d, for positive denominators. */
function larger(a: bigint, b: bigint, c: bigint, d: bigint): boolean {
  return a * d > c * b;
}

/**
 * Owed amounts by the rule text: each seat's exact share as a fraction, floored; then, one unit
 * at a time, the seat not yet given a unit whose remainder is largest, ties going to the seat met
 * first when walking the seats sorted by id from FNV-1a(entity id) mod n.
 */
export function oracleOwed(
  tot: number,
  split: OracleSplit,
  entityId: string,
): Record<string, number> {
  const total = BigInt(tot);
  const exact = new Map<string, [bigint, bigint]>();
  if (split.m === 'equal') {
    for (const seat of split.in.seats) exact.set(seat, [total, BigInt(split.in.seats.length)]);
  } else {
    let weights = 0n;
    for (const weight of Object.values(split.in)) weights += BigInt(weight);
    for (const [seat, weight] of Object.entries(split.in))
      exact.set(seat, [total * BigInt(weight), weights]);
  }
  const sorted = [...exact.keys()].sort();
  const n = sorted.length;
  const start = Number(oracleHash(entityId) % BigInt(n));
  const owed = new Map<string, bigint>();
  const remainder = new Map<string, [bigint, bigint]>();
  let handed = 0n;
  for (const [seat, [num, den]] of exact) {
    let floor = num / den;
    if (floor * den > num) floor -= 1n;
    owed.set(seat, floor);
    remainder.set(seat, [num - floor * den, den]);
    handed += floor;
  }
  const given = new Set<string>();
  for (let left = total - handed; left > 0n; left -= 1n) {
    let best: string | null = null;
    for (let step = 0; step < n; step += 1) {
      const seat = sorted[(start + step) % n] as string;
      if (given.has(seat)) continue;
      const [a, b] = remainder.get(seat) as [bigint, bigint];
      const current = best === null ? null : (remainder.get(best) as [bigint, bigint]);
      if (current === null || larger(a, b, current[0], current[1])) best = seat;
    }
    const winner = best as string;
    given.add(winner);
    owed.set(winner, (owed.get(winner) as bigint) + 1n);
  }
  return Object.fromEntries(sorted.map((seat) => [seat, Number(owed.get(seat))]));
}
