import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/lib/app/app.svelte';
import { begin } from '../../../src/lib/app/begin';
import { DB_NAME, openDb } from '../../../src/lib/db/schema';
import { SettingsStore } from '../../../src/lib/db/settings';
import { opened } from '../../../src/lib/app/links';
import { update } from '../../../src/lib/app/update.svelte';
import { deleteDatabase, newName, until } from '../db/names';

const before = location.pathname + location.search;
const apps: App[] = [];
const names: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  delete window.__pkFloor;
  delete window.__pkAlive;
  update.stop();
  opened.clear();
  history.replaceState(null, '', before);
  for (const each of document.querySelectorAll('form')) each.remove();
  for (const app of apps.splice(0)) app.close();
  for (const name of names.splice(0)) await deleteDatabase(name);
});
/** Opens the app of a page, which nothing answers. */
const open = (): App => {
  const send = (): Promise<{ kind: 'offline' }> => Promise.resolve({ kind: 'offline' });
  const name = newName();
  const app = new App({ name, transport: { send } });
  apps.push(app);
  names.push(name);
  return app;
};
const refuse = (): never => {
  throw new DOMException('not allowed', 'SecurityError');
};

describe('the first moment of a page', () => {
  it('has the look that was chosen before anything is drawn', async () => {
    const db = openDb();
    await new SettingsStore(db).set({ theme: 'dark' });
    db.close();
    names.push(DB_NAME);
    let look: string | undefined;
    await begin(
      () => undefined,
      () => {
        const app = open();
        vi.spyOn(app, 'start').mockImplementation(() => {
          look = document.documentElement.dataset['theme'];
          return Promise.resolve();
        });
        return app;
      },
    );
    expect(look).toBe('dark');
    delete document.documentElement.dataset['theme'];
  });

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

  it('watches for new versions with this app, and says that it does', async () => {
    const start = vi.spyOn(update, 'start').mockImplementation(() => {
      expect(window.__pkAlive).toBeUndefined();
    });
    const app = open();
    await begin(
      () => undefined,
      () => app,
    );
    expect(start.mock.calls).toEqual([[app]]);
    expect(window.__pkAlive).toBe(true);
    await until(() => app.phase === 'signed_out');
  });

  it('keeps the page for whatever is typed into a form', async () => {
    const app = open();
    await begin(
      () => undefined,
      () => app,
    );
    const field = document.createElement('input');
    document.body.appendChild(document.createElement('form')).append(field);
    field.focus();
    field.value = 'a';
    field.dispatchEvent(new Event('input', { bubbles: true }));
    expect(update.isHeld('typing')).toBe(true);
    field.form?.remove();
    await until(() => !update.isHeld('typing'));
    await until(() => app.phase === 'signed_out');
  });

  it('gives a link back to the address when this version cannot start', async () => {
    const link = '/g/0199f2a0-0000-7000-a000-000000000001#AbCdEfGhIjKlMnOpQrSt-_';
    history.replaceState(null, '', link);
    const fail = (): never => {
      expect(location.hash).toBe('');
      throw new Error('broken');
    };
    await expect(begin(() => undefined, fail)).rejects.toThrow('broken');
    expect(location.pathname + location.hash).toBe(link);
    expect(window.__pkAlive).toBeUndefined();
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

describe('the ports of the running app', () => {
  it('see to it that the page is loaded again only when nobody loses by it', async () => {
    const ports = open()['p'];
    const [reload, forceUpdate] = [
      vi.spyOn(update, 'reload').mockImplementation(() => undefined),
      vi.spyOn(update, 'forceUpdate').mockResolvedValue(),
    ];
    ports.reload();
    expect(reload).toHaveBeenCalledOnce();
    await ports.forceUpdate();
    expect(forceUpdate).toHaveBeenCalledOnce();
    const free = ports.hold('session');
    expect(update.isHeld('session')).toBe(true);
    let isFree = false;
    const upgrade = ports.upgrade().then(() => (isFree = true));
    await new Promise((done) => setTimeout(done, 600));
    expect(isFree).toBe(false);
    free();
    await upgrade;
    expect(update.isHeld('session')).toBe(false);
  });
});
