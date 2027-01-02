import { seededRng, TEST_EPOCH, testClock } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { deriveId, newEntityId, newShortId } from '../../src/ids';
import { formatMinor, parseDecimal } from '../../src/money/amount';
import { fnv1a32, rotationStart, uuidBytes } from '../../src/money/rotation';
import { computeOwed } from '../../src/splits/owed';
import { text } from '../../src/schemas/common';
import { parseWith } from '../../src/schemas/issues';
import { graphemeCount, isBlank, normalizeText } from '../../src/text/normalize';
import { syncNames, syncWeight } from '../../src/weight';

const E1 = '0199f2a0-0000-7000-8000-000000000001';
const GROUP = '0199f2a0-0000-7000-8000-0000000000aa';
const SCOTLAND = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}';

describe('cross-runtime vectors (spec 7.11, 12.2; Review Focus 1)', () => {
  it('normalizes typed text the same way', () => {
    const vectors: readonly (readonly [string, string, string])[] = [
      ['Sam\u{202E}Lee', 'SamLee', 'SamLee'],
      [' Ana\u{A0}\u{A0}Lopez ', 'Ana Lopez', 'Ana\u{A0}\u{A0}Lopez'],
      ['Chloe\u{301}', 'Chlo\u{E9}', 'Chlo\u{E9}'],
      ['x\u{E0041}y', 'xy', 'xy'],
      ['x\u{E0001}y', 'xy', 'xy'],
      [
        'a\u{301}\u{301}\u{301}\u{200D}\u{301}\u{200C}\u{301}',
        '\u{E1}\u{301}\u{301}\u{200D}\u{301}\u{200C}',
        '\u{E1}\u{301}\u{301}\u{200D}\u{301}\u{200C}',
      ],
      [
        'a\u{300}\u{301}\u{302}\u{303}\u{304}',
        '\u{E0}\u{301}\u{302}\u{303}',
        '\u{E0}\u{301}\u{302}\u{303}',
      ],
      ['line\r\nbreak', 'line break', 'line\nbreak'],
      [SCOTLAND, SCOTLAND, SCOTLAND],
      ['Sa\u{AD}m', 'Sam', 'Sam'],
      ['Sa\u{34F}m', 'Sam', 'Sam'],
      ['Sa\u{115F}\u{1160}m', 'Sam', 'Sam'],
      ['Sa\u{17B4}\u{17B5}m', 'Sam', 'Sam'],
      ['Sa\u{2061}\u{2064}m', 'Sam', 'Sam'],
      ['Sa\u{206A}\u{206F}m', 'Sam', 'Sam'],
      ['Sa\u{3164}m', 'Sam', 'Sam'],
      ['Sa\u{FFA0}m', 'Sam', 'Sam'],
      ['Sa\u{2065}m', 'Sam', 'Sam'],
      ['Sa\u{FFF0}\u{FFF4}\u{FFF8}m', 'Sam', 'Sam'],
      ['Sa\u{FFF9}\u{FFFB}m', 'Sam', 'Sam'],
      ['Sa\u{1BCA0}\u{1BCA3}m', 'Sam', 'Sam'],
      ['Sa\u{1D173}\u{1D17A}m', 'Sam', 'Sam'],
      ['Sa\u{E0080}\u{E00FF}m', 'Sam', 'Sam'],
      ['Sa\u{E01F0}\u{E0FFF}m', 'Sam', 'Sam'],
      ['\u{2800}Sam\u{2800} \u{2800}Lee\u{2800}', 'Sam Lee', 'Sam   Lee'],
      [
        '\u{845B}\u{E0100}\u{2764}\u{FE0F}',
        '\u{845B}\u{E0100}\u{2764}\u{FE0F}',
        '\u{845B}\u{E0100}\u{2764}\u{FE0F}',
      ],
      ['\u{6CC}\u{200C}\u{631}', '\u{6CC}\u{200C}\u{631}', '\u{6CC}\u{200C}\u{631}'],
    ];
    for (const [input, line, multiline] of vectors) {
      expect([normalizeText(input, 'line'), normalizeText(input, 'multiline')]).toEqual([
        line,
        multiline,
      ]);
    }
  });

  it('counts graphemes the same way', () => {
    const vectors: readonly (readonly [string, number])[] = [
      ['\u{1F469}\u{200D}\u{1F469}\u{200D}\u{1F467}\u{200D}\u{1F466}', 1],
      ['\u{1F3F3}\u{FE0F}\u{200D}\u{1F308}', 1],
      ['\u{1F44B}\u{1F3FD}', 1],
      ['\u{1F1EF}\u{1F1F5}\u{1F1FA}\u{1F1F8}', 2],
      ['\u{1100}\u{1161}\u{11A8}', 1],
      ['e\u{301}\u{302}', 1],
      ['\u{915}\u{93F}', 1],
      ['Kai \u{1F468}\u{200D}\u{1F373}', 5],
      [SCOTLAND, 1],
    ];
    expect(vectors.map(([text]) => graphemeCount(text))).toEqual(vectors.map(([, count]) => count));
  });

  it('counts some scripts differently, and says so (Unicode 15.1 and 16 conjunct rules)', () => {
    // V8 with ICU 78 (Node 24, workerd) answers 1 for each of these; WebKit 27.2 answers 2, and so
    // will every engine whose ICU is older than the rule. The Worker's count is the one that
    // decides (spec 7.11); a phone never refuses, on its own count, text it did not change.
    const conjuncts = [
      '\u{179F}\u{17D2}\u{179A}\u{17B8}',
      '\u{1000}\u{1039}\u{1000}',
      '\u{1B13}\u{1B44}\u{1B13}',
      '\u{A98F}\u{A9C0}\u{A98F}',
    ];
    for (const syllable of conjuncts) expect([1, 2], syllable).toContain(graphemeCount(syllable));
  });

  it('refuses blank and oversized text the same way', () => {
    const blanks = [
      '\u{200D}',
      '\u{3164}',
      '\u{AD}',
      '\u{2800}',
      '\u{FE0F}',
      '\u{115F}\u{1160}',
      '\u{34F}\u{17B5}',
    ];
    expect(blanks.map((blank) => isBlank(normalizeText(blank, 'line')))).toEqual(
      blanks.map(() => true),
    );
    expect(['Ana', '\u{1F33B}', '\u{5C71}', '\u{2E}'].map((shown) => isBlank(shown))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    const one = `\u{1F468}${'\u{200D}\u{1F468}'.repeat(213)}`;
    expect([graphemeCount(one), parseWith(text('line', 40), one)]).toEqual([
      1,
      { ok: false, issues: [{ path: '', code: 'too_long' }] },
    ]);
  });

  it('hashes ids and starts rotations the same way', () => {
    expect([fnv1a32(uuidBytes(E1)), fnv1a32(uuidBytes(GROUP))]).toEqual([0x01eaee32, 0xa8ebf517]);
    expect([rotationStart(E1, 7), rotationStart(GROUP, 50)]).toEqual([1, 41]);
  });

  it('reads and writes amounts the same way', () => {
    expect([
      parseDecimal('10.01', 2),
      parseDecimal('-0.005', 3),
      parseDecimal('1000', 0),
      parseDecimal('0.0001', 4),
    ]).toEqual([1001n, -5n, 1000n, 1n]);
    expect([
      formatMinor(1001n, 2),
      formatMinor(-5n, 3),
      formatMinor(1000n, 0),
      formatMinor(10_000_000_000_000n, 4),
    ]).toEqual(['10.01', '-0.005', '1000', '1000000000.0000']);
  });

  it('splits bills the same way', () => {
    expect(
      computeOwed(
        { m: 'equal', in: { seats: ['s000000001', 's000000002', 's000000003'] } },
        1000,
        E1,
      ),
    ).toEqual({
      ok: true,
      owed: { s000000001: 333, s000000002: 334, s000000003: 333 },
    });
    expect(
      computeOwed(
        { m: 'shares', in: { s000000001: 2000, s000000002: 1000, s000000003: 1000 } },
        1001,
        GROUP,
      ),
    ).toEqual({
      ok: true,
      owed: { s000000001: 501, s000000002: 250, s000000003: 250 },
    });
  });

  it('weighs a sync the same way (M21)', () => {
    expect(syncWeight({ items: { lines: [{}, {}, {}] }, owed: { a: 1, b: 2 } })).toBe(7);
    expect([
      syncWeight({ owed: { a: 1 } }),
      syncWeight('x'),
      syncWeight({ items: { lines: 'x' }, owed: [] }),
    ]).toEqual([1, 1, 1]);
    expect([
      syncWeight({ items: { lines: [{}, {}, {}] }, owed: {} }),
      syncWeight({ items: { lines: [{}, {}] } }),
    ]).toEqual([4, 3]);
    expect(
      syncWeight({
        items: { lines: [{ claims: { a: 1, b: 1, c: 1 } }, 7, { claims: [1, 2, 3, 4] }] },
        owed: { a: 1 },
      }),
    ).toBe(10);
    const lines = { lines: [{}, {}] };
    expect([
      syncWeight({
        items: lines,
        owed: {},
        split: { m: 'equal', in: { seats: ['a', 'b', 'c', 'd'] } },
      }),
      syncWeight({ items: lines, owed: {}, split: { m: 'shares', in: { a: 1, b: 1, c: 1 } } }),
      syncWeight({ items: lines, owed: {}, split: { m: 'shares', in: 7 } }),
      syncWeight({ items: lines, owed: {}, split: 'x' }),
    ]).toEqual([9, 7, 3, 3]);
  });

  it('cuts runs of marks the same way, wherever they begin and however long they are', () => {
    const marks = '\u{323}\u{301}\u{1D165}';
    // At most 30 of a run go on, which shows when the last of them belongs before the others.
    for (const [n, kept] of [
      [29, '\u{316}\u{301}\u{301}'],
      [30, '\u{301}\u{301}\u{301}'],
    ] as const)
      for (const before of ['', 'a', 'b\u{301}\u{200D}'])
        expect(normalizeText(`${before}x${'\u{301}'.repeat(n)}\u{316}y`, 'multiline')).toBe(
          `${before}x${kept}y`.normalize('NFC'),
        );
    expect(normalizeText(`x${marks.repeat(40)}y`.repeat(3), 'line')).toBe(
      normalizeText(`x${marks.repeat(10)}y`.repeat(3), 'line'),
    );
  });

  it('counts the names of a sync the same way', () => {
    const creates = (s: unknown): unknown => ({ k: 'expense.put', b: 0, s });
    const [two, three] = [
      { a: 1, b: 2 },
      { a: 1, b: 2, c: 3 },
    ];
    expect(
      [
        creates({ owed: three, split: { m: 'shares', in: two }, pay: [{}] }),
        creates({ owed: {}, split: { m: 'equal', in: { seats: ['a', 'b', 'c', 'd'] } } }),
        creates({ owed: two, pay: [{}, {}, {}, {}, {}] }),
        { k: 'expense.put', b: 1, s: { owed: three } },
        { k: 'undo', ek: 'expense', b: 1, u: 1 },
        { k: 'undo', ek: 'comment', b: 1, u: 1 },
        { k: 'seat.add', s: { name: 'x' } },
        creates({
          owed: two,
          notes: '\u{1F600}'.repeat(20),
          d: '\u{E9}\u{FB2C}\u{D800}'.repeat(4),
        }),
        'x',
      ].map(syncNames),
    ).toEqual([23, 24, 25, 220, 470, 145, 20, 25, 0]);
  });

  it('derives and makes ids the same way (M18)', () => {
    expect(deriveId('6ba7b810-9dad-11d1-80b4-00c04fd430c8', 'python.org')).toBe(
      '886313e1-3b8a-5372-9b90-0c9aee199e5d',
    );
    expect([
      deriveId(GROUP, 'USD'),
      deriveId(GROUP, 'EUR'),
      deriveId(E1, 'row 0'),
      deriveId(E1, 'row 1'),
      deriveId(E1, ''),
    ]).toEqual([
      '7b42f421-dd18-560d-ad72-6b590a959b17',
      'd5900c58-795e-518f-a3a2-cc91f9044396',
      'fc86f510-3e92-53e9-b100-3f3cf4f434bc',
      'b62f470f-54a6-519f-b3a0-8c9e809d92fa',
      '75d5f77d-6176-515a-9149-d4d69e161d42',
    ]);
    expect(newEntityId(testClock(TEST_EPOCH), seededRng(1))).toBe(
      '01a13cdb-cc00-7705-b1c1-c62ebd22e0b2',
    );
    expect([newShortId(seededRng(1)), newShortId(seededRng(7))]).toEqual([
      'k9bxbggwgh',
      'cjyp7mnbdr',
    ]);
  });
});
