/** Who sends the ops of a request. */
export type Actor = {
  deviceKind: 'account' | 'guest';
  accountId: string | null;
  deviceId: string;
  /** The changes this device has made today. */
  opsToday: number;
  /** The bytes they stored. */
  bytesToday: number;
};
