/** What the error screen says: the address leads `nowhere`, this page is too `old`, or something `failed`. */
export type FailKind = 'nowhere' | 'old' | 'failed';

/** What a browser says when a part of the app did not load: Chromium, Safari, Firefox, and a wrong kind of file. */
const NOT_LOADED =
  /dynamically imported module|Importing a module script failed|module script|MIME type|Unable to preload CSS/i;

/** Says why a screen is not there, from what SvelteKit caught. */
export function failKind(caught: {
  kind: 'app' | 'framework' | 'unknown';
  error: unknown;
}): FailKind {
  const { kind, error } = caught;
  if (kind !== 'unknown')
    return (error as { status?: unknown } | null)?.status === 404 ? 'nowhere' : 'failed';
  return error instanceof Error && NOT_LOADED.test(error.message) ? 'old' : 'failed';
}
