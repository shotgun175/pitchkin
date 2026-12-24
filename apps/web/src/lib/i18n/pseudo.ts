// The made-up language en-XA. It is English that is longer, accented and in brackets, so a screen shows
// at once which text is cut off, does not fit, or never went through the translation.
import type { Compiled, Part } from './format.ts';

const PLAIN = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const ACCENTED = [
  ...'\u00e5\u0180\u00e7\u00f0\u00e9\u0192\u011d\u0125\u00ee\u0135\u0137\u013c\u1e3f\u00f1\u00f6\u00fe\u01eb\u0155\u0161\u0163\u00fb\u1e7d\u0175\u1e8b\u00fd\u017e',
  ...'\u00c5\u0181\u00c7\u00d0\u00c9\u0191\u011c\u0124\u00ce\u0134\u0136\u013b\u1e3e\u00d1\u00d6\u00de\u01ea\u0154\u0160\u0162\u00db\u1e7c\u0174\u1e8a\u00dd\u017d',
];
const MORE = 0.35;

const accent = (text: string): string =>
  text.replace(/[a-z]/gi, (letter) => ACCENTED[PLAIN.indexOf(letter)] ?? letter);

/** Turns one line of parts around: a choice alone has its brackets in each branch, so there is one pair. */
function bracket(parts: Part[]): Part[] {
  const turned = parts.map((part): Part => {
    if (typeof part === 'string') return accent(part);
    if (!('k' in part)) return part;
    const branches = Object.entries(part.o).map(([name, branch]) => [name, bracket(branch)]);
    return { ...part, o: Object.fromEntries(branches) as Record<string, Part[]> };
  });
  const [first] = turned;
  if (turned.length === 1 && typeof first === 'object' && 'k' in first) return turned;
  const letters = parts.reduce(
    (sum, part) => sum + (typeof part === 'string' ? part.length : 0),
    0,
  );
  return ['[', ...turned, `${'~'.repeat(Math.ceil(letters * MORE))}]`];
}

/**
 * Makes the text of the made-up language. Arguments and the branches of a choice stay what they are.
 *
 * @param m The English message.
 * @returns The message in the made-up language.
 */
export function pseudo(m: Compiled): Compiled {
  if (typeof m !== 'string') return bracket(m);
  return bracket([m]).join('');
}
