import { describe, expect, it } from 'vitest';
import { auditProblems, seriousAdvisories, type AuditReport } from '../audit-check.mjs';

const report: AuditReport = {
  vulnerabilities: {
    left: {
      name: 'left',
      via: [
        {
          name: 'left',
          severity: 'high',
          title: 'Prototype pollution',
          url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc',
        },
        {
          name: 'left',
          severity: 'low',
          title: 'Minor',
          url: 'https://github.com/advisories/GHSA-low1-low2-low3',
        },
      ],
    },
    right: { name: 'right', via: ['left'] },
  },
};
const NOW = new Date('2026-10-16T12:00:00Z');

describe('seriousAdvisories', () => {
  it('keeps high and critical advisories once each', () => {
    expect(seriousAdvisories(report)).toEqual([
      { id: 'GHSA-aaaa-bbbb-cccc', name: 'left', severity: 'high', title: 'Prototype pollution' },
    ]);
    expect(seriousAdvisories({})).toEqual([]);
  });
});

describe('auditProblems (spec 11.11)', () => {
  it('fails an advisory that no live allowlist entry names', () => {
    expect(auditProblems(seriousAdvisories(report), [], NOW)).toEqual([
      'left: high advisory GHSA-aaaa-bbbb-cccc (Prototype pollution)',
    ]);
  });

  it('accepts an allowlisted advisory for 30 days, then fails the stale entry', () => {
    const fresh = [
      { id: 'GHSA-aaaa-bbbb-cccc', reason: 'no fix released yet', added: '2026-10-01' },
    ];
    const stale = [
      { id: 'GHSA-aaaa-bbbb-cccc', reason: 'no fix released yet', added: '2026-09-01' },
    ];
    expect(auditProblems(seriousAdvisories(report), fresh, NOW)).toEqual([]);
    expect(auditProblems(seriousAdvisories(report), stale, NOW)).toHaveLength(2);
  });
});
