// The engine's public API (spec 7.11): the phone and the Worker import only from here.
export type { Clock, Rng } from './ports';
export { formatMinor, MAX_AMOUNT, MAX_MINOR, parseDecimal, withinCap } from './money/amount';
export { CURRENCY_EXPONENTS, CURRENCY_LIST_DATE, currencyExponent } from './money/currencies';
export { EngineError, type EngineErrorCode } from './errors';
export { addRational, compareRational, floorOf, ratio, type Rational } from './money/rational';
export { fnv1a32, rotationStart, uuidBytes } from './money/rotation';
export { allocate, bySeatId } from './money/round';
export {
  graphemeCount,
  LIMITS,
  MAX_GROUP_CURRENCIES,
  MAX_GROUP_SEATS,
  MAX_LINE_FEEDS,
  MAX_SCANNED_LINES,
  normalizeText,
  type TextKind,
} from './text/normalize';
export { isObject } from './json';
export { ENGINE_VERSION, ENGINE_VERSIONS, SCHEMA_VERSION } from './version';
export {
  ISSUE_CODES,
  parseWith,
  toIssues,
  type Issue,
  type IssueCode,
  type Result,
} from './schemas/issues';
export {
  CATEGORIES,
  CATEGORY_CODES,
  DEFAULT_CATEGORY,
  isCategory,
  parentCategory,
  shownCategory,
} from './schemas/categories';
export { DEVICE_ALIAS, isDay, SHORT_ID, UUID } from './schemas/common';
export {
  ExpenseStateSchema,
  ItemLineSchema,
  SplitSchema,
  TombstoneSchema,
  type ExpenseState,
  type ItemLine,
  type Split,
} from './schemas/expense';
export {
  checkExpense,
  computeOwed,
  equalShares,
  weightedShares,
  type OwedResult,
} from './splits/owed';
