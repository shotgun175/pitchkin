/**
 * Reports how often the page's content policy was violated. The client keeps what it took until an answer
 * came, so each violation is given once.
 *
 * @param counts How often each directive was violated since the page was opened; tt.js counts on.
 * @returns A function that gives what is new since it was last called, or null.
 */
export function cspDiag(
  counts: Record<string, number>,
): () => { csp: number; dirs: Record<string, number> } | null {
  const told = new Map<string, number>();
  return () => {
    const news = Object.entries(counts)
      .map(([name, n]) => [name, n - (told.get(name) ?? 0)] as const)
      .filter(([, n]) => n > 0);
    for (const [name, n] of news) told.set(name, (told.get(name) ?? 0) + n);
    if (news.length === 0) return null;
    return { csp: news.reduce((sum, [, n]) => sum + n, 0), dirs: Object.fromEntries(news) };
  };
}
