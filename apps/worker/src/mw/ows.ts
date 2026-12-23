/**
 * Removes the spaces and tabs around a part of a header, and nothing else. The language's own trim also
 * removes spaces that a browser counts as part of the text, so the two would read a header differently.
 */
export function trimOws(text: string): string {
  return text.replace(/^[ \t]+/, '').replace(/[ \t]+$/, '');
}
