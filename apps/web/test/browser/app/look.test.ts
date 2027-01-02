import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useTheme } from '../../../src/lib/app/theme';
import type { Settings } from '../../../src/lib/db/defaults';
import { TOKENS } from '../../../src/lib/ui/tokens';

const { light, dark } = TOKENS.bg;
const bars: HTMLMetaElement[] = [];
beforeEach(() => {
  for (const [name, color] of Object.entries({ light, dark })) {
    const bar = document.createElement('meta');
    bar.name = 'theme-color';
    bar.content = color;
    bar.media = `(prefers-color-scheme: ${name})`;
    document.head.append(bar);
    bars.push(bar);
  }
});
afterEach(() => {
  delete document.documentElement.dataset['theme'];
  for (const bar of bars.splice(0)) bar.remove();
});
const seen = (): unknown[] => [
  document.documentElement.dataset['theme'],
  ...bars.map(({ content }) => content),
];

describe('the look that a person chose', () => {
  it('is that of the page and of the bar of the browser, whatever the phone says', () => {
    useTheme('dark');
    expect(seen()).toEqual(['dark', dark, dark]);
    useTheme('light');
    expect(seen()).toEqual(['light', light, light]);
  });

  it('is that of the phone again', () => {
    useTheme('dark');
    useTheme('system');
    expect(seen()).toEqual([undefined, light, dark]);
  });

  it('is that of the phone for whatever else is stored', () => {
    useTheme('dark');
    useTheme('constructor' as Settings['theme']);
    expect(seen()).toEqual([undefined, light, dark]);
  });
});
