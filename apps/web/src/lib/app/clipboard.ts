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

/**
 * Copies a text. It has to come from a tap. Phones may show it on other devices and in a list of what was
 * copied, so nothing is copied that the person did not ask for.
 *
 * @returns Whether it was copied.
 */
export async function writeCopied(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
