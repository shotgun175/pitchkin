import type { SyncConfig } from '@pitchkin/engine';
import type { App } from '../../../src/lib/app/app.svelte';
import type { HoldReason, Updates, UpdateState } from '../../../src/lib/app/update.svelte';
import type { SettingsStore, SignupState } from '../../../src/lib/db/settings';

/** What a test sets, and what it is asked. */
type Told = Pick<
  App,
  | 'phase'
  | 'reason'
  | 'pending'
  | 'lost'
  | 'stranded'
  | 'undropped'
  | 'discarded'
  | 'full'
  | 'online'
  | 'last'
  | 'unsent'
  | 'config'
  | 'identity'
  | 'refusedIn'
  | 'time'
  | 'answered'
  | 'nextTry'
  | 'tried'
  | 'lostCodes'
  | 'canSave'
>;

/** The time of an app that a test sets. */
export const NOW = 1_800_000_000_000;

/** An app that says whatever a test wants, so that every screen of the frame can be seen without its story. */
export class ShownApp implements Told {
  phase = $state<App['phase']>('ready');
  reason = $state<App['reason']>(null);
  pending = $state(false);
  lost = $state(0);
  stranded = $state<number | null>(0);
  undropped = $state(0);
  discarded = $state(0);
  full = $state(false);
  online = $state(true);
  last = $state.raw<App['last']>({ status: 'done', discarded: 0, newOps: 0, gone: [] });
  unsent = $state<App['unsent']>({
    ...{ waiting: 0, blocked: 0, oldest: null, over24h: false },
    ...{ kept: 0, keptGuest: 0, nobodys: { count: 0, oldest: null } },
  });
  config = $state<App['config']>(null);
  identity = $state.raw<App['identity']>({ tag: 'tag', account: 'someone' });
  refusedIn = $state<readonly string[]>([]);
  time = $state(NOW);
  answered = $state(true);
  nextTry = $state(0);
  tried = $state(true);
  lostCodes = $state(0);
  /** Whether nobody can say who is here, although somebody was. */
  isAsking = $state(false);
  /** The sign-up that waits on the phone. */
  begun: SignupState | null = null;
  readonly signup = {
    get: () => Promise.resolve(this.begun),
    peek: () => Promise.resolve(this.begun),
  };
  readonly settings: SettingsStore;

  constructor(settings: SettingsStore) {
    this.settings = settings;
  }

  get canSave(): boolean {
    return this.phase === 'ready' && !this.isAsking;
  }
  /** The app as a component takes it. */
  get asApp(): App {
    return this as unknown as App;
  }
  watchTime(): () => void {
    return () => undefined;
  }
  /** Says what the server says beside the groups. */
  notices(...notices: SyncConfig['notices']): void {
    this.config = {
      ...{ vapid: { key: '', fp: '' }, push: { fp: '', subscribed: false, ep: null } },
      ...{ min_version: '0.0.0', notices },
    };
  }
}

/** The updates, as a test wants them. */
export class ShownUpdate implements Pick<Updates, 'state' | 'asked' | 'isBusy'> {
  state = $state<UpdateState>('none');
  asked = $state(false);
  isBusy = $state(false);
  isTyping = $state(false);
  hasCodes = $state(false);
  isHeld(reason: HoldReason): boolean {
    return reason === 'codes' ? this.hasCodes : this.isTyping;
  }
  apply(): Promise<void> {
    this.asked = true;
    return Promise.resolve();
  }
  reload(): void {
    this.asked = true;
  }
}
