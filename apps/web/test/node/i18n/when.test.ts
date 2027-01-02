import { expect, it, vi } from 'vitest';
import { formatWhen } from '../../../src/lib/i18n/intl.ts';

vi.mock('virtual:catalog/time', () => ({
  default: { en: { 'time.now': 'just now' }, de: { 'time.now': 'gerade eben' } },
}));

it('takes the words of the language for each of its regions', () => {
  expect(formatWhen(0, 0, 'de')).toBe('gerade eben');
  expect(formatWhen(0, 0, 'de-AT')).toBe('gerade eben');
  expect(formatWhen(0, 0, 'fr-CA')).toBe('just now');
});
