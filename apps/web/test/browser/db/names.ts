/** Files share the databases of a browser, and one may leave something behind. Each has a page of its own. */
const FILE = performance.timeOrigin;
let made = 0;

/** A name for a database that no other test uses. */
export const newName = (): string => {
  made += 1;
  return `test-${FILE}-${made}`;
};

/** The names of all databases there are. */
export const databases = async (): Promise<string[]> =>
  (await indexedDB.databases()).map(({ name }) => name ?? '');

/** Deletes a database as another tab does, and waits for the end of it. */
export const deleteDatabase = (name: string): Promise<void> =>
  new Promise((done, fail) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => done();
    request.onerror = () => fail(request.error ?? new Error('not deleted'));
  });

/** Waits until something is so. */
export async function until(is: () => boolean | Promise<boolean>, ms = 5_000): Promise<void> {
  for (let waited = 0; waited < ms; waited += 10) {
    if (await is()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error('it did not come to be so');
}
