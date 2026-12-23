import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { ISSUE_CODES, parseWith } from '../../src/schemas/issues';

const Inner = v.strictObject({ name: v.pipe(v.string('type'), v.minLength(1, 'empty')) }, 'type');
const Outer = v.strictObject(
  {
    inner: Inner,
    owed: v.record(v.pipe(v.string('type'), v.regex(/^s\d$/, 'seat_id')), v.number('type'), 'type'),
    list: v.array(v.number('type'), 'type'),
  },
  'type',
);

describe('validation issues (spec 7.11)', () => {
  it('answers success with the parsed value', () => {
    expect(parseWith(Outer, { inner: { name: 'a' }, owed: { s1: 1 }, list: [1] })).toEqual({
      ok: true,
      value: { inner: { name: 'a' }, owed: { s1: 1 }, list: [1] },
    });
  });

  it('reports a missing key at its own path', () => {
    expect(parseWith(Outer, { owed: {}, list: [] })).toEqual({
      ok: false,
      issues: [{ path: 'inner', code: 'missing' }],
    });
  });

  it('reports an unknown key at its parent, never the key a person typed (Review Focus 5)', () => {
    const typed = 'Sam owes $40';
    const result = parseWith(Outer, { inner: { name: 'a', [typed]: 1 }, owed: {}, list: [] });
    expect(result).toEqual({ ok: false, issues: [{ path: 'inner', code: 'unknown_key' }] });
    expect(JSON.stringify(result)).not.toContain('Sam');
  });

  it('reports a malformed record key at the record, never the key (Review Focus 5)', () => {
    const result = parseWith(Outer, {
      inner: { name: 'a' },
      owed: { 'Sam owes $40': 1 },
      list: [],
    });
    expect(result).toEqual({ ok: false, issues: [{ path: 'owed', code: 'seat_id' }] });
  });

  it('drops an issue inside the value of a malformed key, which the key reports (Review Focus 5)', () => {
    const result = parseWith(Outer, {
      inner: { name: 'a' },
      owed: { 'Sam owes $40': 'x', s1: 'y' },
      list: [],
    });
    expect(result).toEqual({
      ok: false,
      issues: [
        { path: 'owed', code: 'seat_id' },
        { path: 'owed.s1', code: 'type' },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('Sam');
  });

  it('names record values and list items by key and index', () => {
    expect(parseWith(Outer, { inner: { name: '' }, owed: { s1: 'x' }, list: [1, 'y'] })).toEqual({
      ok: false,
      issues: [
        { path: 'inner.name', code: 'empty' },
        { path: 'owed.s1', code: 'type' },
        { path: 'list.1', code: 'type' },
      ],
    });
  });

  it('answers invalid when a schema gave no code, so valibot text holding the input never leaks', () => {
    const Plain = v.strictObject({ n: v.number() });
    const result = parseWith(Plain, { n: 'secret value' });
    expect(result).toEqual({ ok: false, issues: [{ path: 'n', code: 'invalid' }] });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('keeps every code a lower-case word', () => {
    expect(ISSUE_CODES).toHaveLength(35);
    for (const code of ISSUE_CODES) expect(code).toMatch(/^[a-z_]+$/);
  });
});
