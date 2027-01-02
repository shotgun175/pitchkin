/**
 * What may get nowhere in one round, and how often before the round leaves it: answers in a row that
 * change nothing, requests with ops that fail, ops of a group the server is too busy for, an item that
 * an answer leaves as it was, whole loads of one group, and pages in a row that do not come.
 */
const MOST = { answer: 3, batch: 2, busy: 5, item: 2, load: 2, page: 3 } as const;

/** A kind of thing that is tried. */
type Kind = keyof typeof MOST;

/**
 * Counts what got nowhere in a round. Every way a round could go round in circles is counted here, so
 * that none of them sends one request after another for as long as a server answers something odd.
 */
export class Tries {
  private readonly counts = new Map<string, number>();

  /** Counts one more try that got nowhere. */
  failed(kind: Kind, id = ''): void {
    const key = `${kind}/${id}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  /** Starts to count again, after one that got somewhere. */
  worked(kind: Kind, id = ''): void {
    this.counts.delete(`${kind}/${id}`);
  }

  /** Says whether something was tried often enough in this round. */
  isOver(kind: Kind, id = ''): boolean {
    return (this.counts.get(`${kind}/${id}`) ?? 0) >= MOST[kind];
  }
}
