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
  MAX_LINE_FEEDS,
  MAX_SCANNED_LINES,
  normalizeText,
  type TextKind,
} from './text/normalize';
