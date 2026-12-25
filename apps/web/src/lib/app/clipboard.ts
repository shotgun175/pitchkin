/**
 * Reads what the person copied last. It has to come from a tap, and even then the browser may ask them.
 *
 * @returns The text; empty when there is none, or when the browser gives none.
 */
export async function readCopied(): Promise<string> {
  try {
    return await navigator.clipboard.readText();
  } catch {
    // A no, or a browser that has no such thing.
    return '';
  }
}

/** Copies a text, which only a tap may do. It says whether the browser took it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
