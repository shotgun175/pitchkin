import { projectRuntime } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';

/** Names the runtime this file runs in, from what each one says about itself. */
function detected(): 'node' | 'workerd' | 'webkit' | 'unknown' {
  const agent = (globalThis as { navigator?: { userAgent?: string } }).navigator?.userAgent ?? '';
  if (agent === 'Cloudflare-Workers') return 'workerd';
  if (agent.startsWith('Node.js/')) return 'node';
  if (/AppleWebKit/.test(agent) && !/Chrome|Chromium/.test(agent)) return 'webkit';
  return 'unknown';
}

describe('the engine projects (spec 12.2)', () => {
  it('runs each project in the runtime it names', () => {
    expect(detected()).toBe(projectRuntime());
  });

  it('has the features the engine relies on: BigInt, NFC and Intl.Segmenter', () => {
    expect(10n ** 13n).toBe(10_000_000_000_000n);
    expect('e\u{301}'.normalize('NFC')).toBe('\u{E9}');
    expect(typeof Intl.Segmenter).toBe('function');
  });
});
