import type { WipeStep } from '../app/wipe';

/** What the app may say in the console: a fixed name and numbers, and never a word of a person. */
export type LogEvent =
  | 'round_failed'
  | 'save_failed'
  | 'update_failed'
  | 'receipts_failed'
  | 'push_failed'
  | 'screen_failed'
  | `wipe_failed_${WipeStep}`;

/** Writes an event to the console; no other file does. */
export const log = (event: LogEvent, numbers: Record<string, number> = {}): void =>
  console.warn(event, numbers);
