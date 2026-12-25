import { expect, it, vi } from 'vitest';
import { askToKeep } from '../../../src/lib/app/persist';
import { DEFAULTS } from '../../../src/lib/db/defaults';

it('asks the browser once to keep what is stored, whatever it says', async () => {
  let now = DEFAULTS;
  const settings = {
    all: () => Promise.resolve(now),
    set: (patch: Partial<typeof now>) => Promise.resolve(void (now = { ...now, ...patch })),
  };
  const persist = vi.fn(() => Promise.resolve(false));
  await askToKeep(settings, { persist });
  await askToKeep(settings, { persist });
  expect(persist).toHaveBeenCalledOnce();
});

it('does not take note of a question that the browser does not know', async () => {
  const set = vi.fn(() => Promise.resolve());
  await askToKeep({ all: () => Promise.resolve(DEFAULTS), set }, undefined);
  await askToKeep({ all: () => Promise.resolve(DEFAULTS), set }, {});
  expect(set).not.toHaveBeenCalled();
});
