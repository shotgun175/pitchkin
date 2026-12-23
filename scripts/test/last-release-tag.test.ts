import { describe, expect, it } from 'vitest';
import { lastReleaseTag } from '../last-release-tag.mjs';

describe('lastReleaseTag', () => {
  it('returns null before the first release (Review Focus 3)', () => {
    expect(lastReleaseTag([])).toBeNull();
    expect(lastReleaseTag(['', 'latest'])).toBeNull();
  });

  it('returns the highest vX.Y.Z and ignores other tags', () => {
    expect(lastReleaseTag(['v0.0.9', 'v0.0.10', 'v0.1.0-rc.1', 'latest', 'v0.0.2'])).toBe(
      'v0.0.10',
    );
  });
});
