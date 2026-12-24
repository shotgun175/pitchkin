import { afterEach, describe, expect, it, vi } from 'vitest';
import { opened, takeLink, watchLinks } from '../../../src/lib/app/links';
import { closeFrames, openFrame, type Frame } from '../frame';

const G = '0199f2a0-0000-7000-a000-000000000001';
const SECRET = 'AbCdEfGhIjKlMnOpQrSt-_';

/** A page at an address, with a state of its own in its history. */
async function pageAt(path: string): Promise<Frame> {
  const frame = await openFrame();
  frame.history.replaceState({ mine: 1 }, '', path);
  return frame;
}

/** What is watched of a frame. */
const pageOf = (frame: Frame): Parameters<typeof watchLinks>[1] => ({
  location: frame.location,
  history: frame.history,
  listen: (kind, fn) => frame.addEventListener(kind, fn),
});

afterEach(() => {
  closeFrames();
  opened.clear();
});

describe('the link a page was opened with', () => {
  it('is taken out of the address, and nothing else of the history changes', async () => {
    const page = await pageAt(`/g/${G}?a=1#${SECRET}`);
    const entries = page.history.length;
    expect(takeLink(page.location, page.history)).toEqual({ kind: 'group', id: G, secret: SECRET });
    expect(page.location.href).toBe(`${location.origin}/g/${G}?a=1`);
    expect(page.history.length).toBe(entries);
    expect(page.history.state).toEqual({ mine: 1 });
  });

  it.each([`/g/${G}#${SECRET}x`, `/g/${G}#`, '/#whatever', `//evil.example/g/${G}#${SECRET}`])(
    'is none at %s, whose fragment goes all the same',
    async (path) => {
      const page = await openFrame();
      page.history.replaceState(null, '', `${location.origin}${path}`);
      expect(takeLink(page.location, page.history)).toBeNull();
      expect(page.location.href).toBe(`${location.origin}${path.split('#')[0] ?? ''}`);
    },
  );

  it('leaves an address without a fragment alone', async () => {
    const page = await pageAt(`/g/${G}`);
    const replace = vi.spyOn(page.history, 'replaceState');
    expect(takeLink(page.location, page.history)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });
});

describe('a page that watches its links', () => {
  it('takes the first, and a second one opened in the same tab, which it goes to', async () => {
    const page = await pageAt(`/g/${G}#${SECRET}`);
    const go = vi.fn();
    watchLinks(go, pageOf(page));
    expect(opened.link?.secret).toBe(SECRET);
    expect(go).not.toHaveBeenCalled();
    const second = SECRET.toUpperCase();
    const seen: string[] = [];
    // The router listens after us, and must never see the secret.
    page.addEventListener('popstate', () => seen.push(page.location.href));
    page.addEventListener('hashchange', () => seen.push(page.location.href));
    page.location.hash = second;
    await vi.waitFor(() => expect(go).toHaveBeenCalled());
    expect(opened.link?.secret).toBe(second);
    expect(page.location.href).not.toContain('#');
    expect(go.mock.calls).toEqual([[`/g/${G}`]]);
    await new Promise((done) => setTimeout(done, 50));
    expect(seen.join()).not.toContain(second);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('keeps the link it has when a fragment that is none comes', async () => {
    const page = await pageAt(`/g/${G}#${SECRET}`);
    const go = vi.fn();
    watchLinks(go, pageOf(page));
    page.location.hash = 'top';
    await vi.waitFor(() => expect(page.location.href).not.toContain('#'));
    expect(opened.link?.secret).toBe(SECRET);
    expect(go).not.toHaveBeenCalled();
  });
});
