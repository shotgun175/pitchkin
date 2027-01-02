// The engine's public API (spec 7.11): the phone and the Worker import only from here.
export type { Clock, Rng } from './ports';
export { formatMinor, MAX_AMOUNT, MAX_MINOR, parseDecimal, withinCap } from './money/amount';
export { CURRENCY_EXPONENTS, CURRENCY_LIST_DATE, currencyExponent } from './money/currencies';
export { EngineError, type EngineErrorCode } from './errors';
export { addRational, compareRational, floorOf, ratio, type Rational } from './money/rational';
export { fnv1a32, rotationStart, uuidBytes } from './money/rotation';
export { allocate, bySeatId } from './money/round';
export {
  BYTES_PER_GRAPHEME,
  graphemeCount,
  LIMITS,
  MAX_GROUP_CURRENCIES,
  MAX_GROUP_SEATS,
  MAX_LINE_FEEDS,
  MAX_SCANNED_LINES,
  normalizeText,
  utf8Length,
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
  MAX_BILL_FILES,
  MAX_ITEM_LINES,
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
export {
  CommentStateSchema,
  DeviceJoinStateSchema,
  DeviceSignoutStateSchema,
  FilePurgeStateSchema,
  GroupStateSchema,
  LinkResetStateSchema,
  LinkSetStateSchema,
  PaymentStateSchema,
  RedactStateSchema,
  SeatStateSchema,
  type CommentState,
  type DeviceJoinState,
  type DeviceSignoutState,
  type FilePurgeState,
  type GroupState,
  type LinkResetState,
  type LinkSetState,
  type PaymentState,
  type RedactState,
  type SeatState,
} from './schemas/states';
export {
  ACTOR_KINDS,
  ENTITY_KINDS,
  KIND_ENTITY,
  OP_KINDS,
  OpRecordSchema,
  type EntityKind,
  type OpKind,
  type OpRecord,
} from './schemas/op';
export {
  addEffect,
  addUnits,
  deltaOf,
  expenseEffect,
  paymentEffect,
  type Effect,
} from './fold/effects';
export {
  applyRedaction,
  isTombstone,
  isUndoable,
  redactOp,
  TOMBSTONE,
  undoState,
} from './fold/history';
export {
  applyOp,
  balancesOf,
  effectOf,
  emptyFold,
  foldFromHeads,
  foldOps,
  redactionsOf,
  type GroupFold,
  type Head,
  type OpKey,
  type SeenRedaction,
  type StoredFold,
} from './fold/fold';
export {
  MAX_STATE_BYTES,
  parseOpRecord,
  SUPPORTED_KINDS,
  validateOpState,
  type OpStateInput,
} from './schemas/validate';
export { deriveId, newEntityId, newShortId } from './ids';
export { syncNames, syncWeight } from './weight';
export { upcast } from './upcast';
export { ERROR_STATUS, type ErrorCode, type RejectReason } from './api/codes';
export { SYNC_LIMITS } from './api/limits';
export {
  ACCOUNT_EVENT_KINDS,
  CSP_DIRECTIVES,
  SECURITY_ALERT_KINDS,
  type AccountEventKind,
} from './api/events';
export type { ByteText } from './api/fields';
export {
  KnownOpSchema,
  PHONE_KINDS,
  SyncRequestSchema,
  type AccountEvent,
  type AccountSet,
  type BootstrapReply,
  type GoneReason,
  type HistoryReply,
  type LinkChange,
  type Me,
  type MembershipRow,
  type OpResult,
  type PhoneOp,
  type SeatView,
  type SyncConfig,
  type SyncReply,
  type SyncRequest,
} from './api/sync';
export {
  FreshSchema,
  InviteCheckSchema,
  PasskeyOptionsSchema,
  PasskeyVerifySchema,
  PasswordChangedSchema,
  PwnedRangeSchema,
  RecoverySchema,
  ResetSchema,
  SigninSchema,
  SignupSchema,
  type Fresh,
  type InviteCheckBody,
  type InviteCheckReply,
  type PasskeyOptions,
  type PasskeyVerify,
  type PasswordChanged,
  type PwnedRange,
  type Recovery,
  type Reset,
  type SessionReply,
  type Signin,
  type Signup,
  type SignupReply,
} from './api/auth';
export {
  JoinPeekSchema,
  JoinSchema,
  type Join,
  type JoinPeek,
  type JoinPeekReply,
  type JoinReply,
  type OpenSeat,
} from './api/join';
export { PushSubscriptionSchema, type PushPayload, type PushSubscriptionBody } from './api/push';
