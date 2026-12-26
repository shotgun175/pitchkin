import { afterEach, expect, it, vi } from 'vitest';
import { writeCopied } from '../../../src/lib/app/clipboard';

afterEach(() => vi.restoreAllMocks());

it('says whether a text was copied', async () => {
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  expect(await writeCopied('one')).toBe(true);
  expect(write.mock.calls).toEqual([['one']]);
  write.mockRejectedValue(new DOMException('no', 'NotAllowedError'));
  expect(await writeCopied('two')).toBe(false);
});

it('says so when the browser has no such thing', async () => {
  vi.spyOn(navigator, 'clipboard', 'get').mockReturnValue(undefined as unknown as Clipboard);
  expect(await writeCopied('one')).toBe(false);
});
