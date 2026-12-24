import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/lib/app/app.svelte';
import { begin } from '../../../src/lib/app/begin';
import { newName, until } from '../db/names';

const apps: App[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  delete window.__pkFloor;
  for (const app of apps.splice(0)) app.close();
});
/** Opens the app of a page, which nothing answers. */
const open = (): App => {
  const send = (): Promise<{ kind: 'offline' }> => Promise.resolve({ kind: 'offline' });
  const app = new App({ name: newName(), transport: { send } });
  apps.push(app);
  return app;
};
const refuse = (): never => {
  throw new DOMException('not allowed', 'SecurityError');
};

describe('the first moment of a page', () => {
  it('starts the app', async () => {
    const app = open();
    await begin(
      () => undefined,
      () => app,
    );
    await until(() => app.phase === 'signed_out');
  });

  it('lets the router go on where the browser refuses all storage, and the app says so', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(refuse);
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(refuse);
    const app = open();
    await begin(
      () => undefined,
      () => app,
    );
    await until(() => app.phase === 'broken');
  });

  it('goes no further below the floor', async () => {
    window.__pkFloor = false;
    const app = open();
    const start = vi.spyOn(app, 'start');
    const end = await Promise.race([
      begin(
        () => undefined,
        () => app,
      ).then(() => 'begun'),
      new Promise((done) => setTimeout(done, 1_500, 'waits')),
    ]);
    expect(end).toBe('waits');
    expect(start).not.toHaveBeenCalled();
  });
});
