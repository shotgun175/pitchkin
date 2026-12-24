import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { formatDay } from '../../../src/lib/i18n/intl.ts';

// Behind Greenwich, a day read as midnight there would be the day before. The browser tests are ahead.
beforeEach(() => {
  vi.stubEnv('TZ', 'Pacific/Pago_Pago');
});
afterEach(() => {
  vi.unstubAllEnvs();
});

it('shows the same day where the clock is 11 hours behind', () => {
  expect(new Date(0).getTimezoneOffset()).toBe(660);
  expect(formatDay('2026-03-08', 'en-US')).toBe('March 8, 2026');
});
