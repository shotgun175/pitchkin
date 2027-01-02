import * as v from 'valibot';

/**
 * Every code a validation issue can carry (spec 7.11). Codes are stable, the phone translates
 * them, and none of them ever holds the input's own values.
 */
export const ISSUE_CODES = [
  'type',
  'missing',
  'unknown_key',
  'invalid',
  'name_invalid',
  'too_long',
  'too_large',
  'empty',
  'duplicate',
  'id',
  'seat_id',
  'line_id',
  'device_id',
  'date',
  'currency',
  'exponent',
  'category',
  'amount',
  'total',
  'decimal',
  'flag',
  'enum',
  'engine_version',
  'split_method',
  'shares_zero',
  'pay_sum',
  'owed_negative',
  'owed_mismatch',
  'same_seat',
  'kind',
  'entity_kind',
  'kind_not_supported',
  'method_not_supported',
  'refund_not_supported',
  'field_not_supported',
  'schema_version',
  'redaction',
] as const;

/** One of the stable issue codes. */
export type IssueCode = (typeof ISSUE_CODES)[number];

/** Where validation failed, as a dot path such as "pay.0.a", and why. */
export type Issue = { readonly path: string; readonly code: IssueCode };

/** A validated value, or the issues that refused it. */
export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly Issue[] };

const KNOWN: ReadonlySet<string> = new Set(ISSUE_CODES);

/**
 * The most issues one answer holds. A person mends a form field by field and no state has 20
 * fields, so more would tell nobody anything and only let a hostile body buy a large answer.
 */
export const MAX_ISSUES = 20;

/** Joins path items into a dot path. */
function dotPath(items: readonly v.IssuePathItem[]): string {
  return items.map((item) => String(item.key)).join('.');
}

/** Turns one valibot issue into a {path, code} pair that never holds a key the input made up. */
function toIssue(issue: v.BaseIssue<unknown>): Issue {
  const items = issue.path ?? [];
  const last = items.at(-1);
  if (issue.type === 'strict_object' && issue.expected === 'never')
    return { path: dotPath(items.slice(0, -1)), code: 'unknown_key' };
  if (issue.type === 'strict_object' && last?.origin === 'key')
    return { path: dotPath(items), code: 'missing' };
  const code = KNOWN.has(issue.message) ? (issue.message as IssueCode) : 'invalid';
  return { path: dotPath(last?.origin === 'key' ? items.slice(0, -1) : items), code };
}

/**
 * Turns valibot issues into {path, code} pairs (spec 7.11). Each schema passes a code as its
 * message, so the message is the code; anything else becomes "invalid". A path never holds a key
 * the input made up: an unknown key or a malformed record key reports its parent's path, and an
 * issue inside the value of a malformed key is dropped, because the key's own issue covers it.
 * Answers at most MAX_ISSUES, the first ones, in time that grows with the issues and no faster.
 */
export function toIssues(issues: readonly v.BaseIssue<unknown>[]): Issue[] {
  const badKeys = new Map<unknown, Set<unknown>>();
  for (const issue of issues) {
    const last = issue.path?.at(-1);
    if (issue.type === 'strict_object' || last?.origin !== 'key') continue;
    const keys = badKeys.get(last.input) ?? new Set();
    badKeys.set(last.input, keys.add(last.key));
  }
  const underBadKey = (item: v.IssuePathItem): boolean =>
    item.origin === 'value' && badKeys.get(item.input)?.has(item.key) === true;
  const answers: Issue[] = [];
  for (const issue of issues) {
    if (answers.length === MAX_ISSUES) break;
    if (!(issue.path ?? []).some(underBadKey)) answers.push(toIssue(issue));
  }
  return answers;
}

/** Validates input against a schema and answers a Result. */
export function parseWith<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
): Result<v.InferOutput<TSchema>> {
  const parsed = v.safeParse(schema, input);
  return parsed.success
    ? { ok: true, value: parsed.output }
    : { ok: false, issues: toIssues(parsed.issues) };
}
