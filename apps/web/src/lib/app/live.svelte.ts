import { liveQuery } from 'dexie';
import { createSubscriber } from 'svelte/reactivity';

/**
 * Keeps the answer to a question to the database up to date, also when another tab changes it. It asks
 * only while something on the screen shows the answer. What was there last stays when the database is gone.
 *
 * @param query The question; everything it reads goes through Dexie.
 * @param first The answer until there is one.
 */
export function live<T>(
  query: () => Promise<T>,
  first: T,
): { readonly value: T; readonly ready: boolean } {
  let value = $state.raw(first);
  let ready = $state(false);
  const subscribe = createSubscriber(() => {
    // Dexie loses the transaction of a question that is not an async function itself.
    const subscription = liveQuery(async () => query()).subscribe({
      next: (answer) => {
        value = answer;
        ready = true;
      },
      error: () => undefined,
    });
    return () => subscription.unsubscribe();
  });
  return {
    get value() {
      subscribe();
      return value;
    },
    get ready() {
      subscribe();
      return ready;
    },
  };
}
