// Which banners stand above a screen: what there is to say, the most important first. Banners.svelte has
// the words.
import type { SyncConfig } from '@pitchkin/engine';
import type { Settings } from '../db/defaults';
import type { App } from './app.svelte';
import type { InstallHint } from './install.svelte';
import type { UpdateState } from './update.svelte';

/** One thing to say. */
export type Shown =
  | {
      kind:
        | 'signing_out'
        | 'typed'
        | 'unsure'
        | 'expired'
        | 'signup'
        | 'codes'
        | 'full'
        | 'undropped'
        | 'discarded'
        | 'nobodys'
        | 'later'
        | 'refused'
        | 'unsent'
        | 'only_here'
        | 'install'
        | 'update'
        | 'maintenance'
        | 'offline';
    }
  | { kind: 'notice'; notice: SyncConfig['notices'][number] };

/** What the banners go by. */
export type Facts = {
  app: Pick<
    App,
    | 'phase'
    | 'reason'
    | 'pending'
    | 'online'
    | 'last'
    | 'unsent'
    | 'discarded'
    | 'undropped'
    | 'full'
    | 'config'
    | 'time'
  >;
  update: UpdateState;
  /** Says that a form stays on the screen although nobody is here any more. */
  isKept: boolean;
  /** Says that the app was opened from the Home Screen. */
  isInstalled: boolean;
  hint: InstallHint;
  /** Says that a sign-up waits on this phone for the person to go on with it, on another screen. */
  hasSignup: boolean;
  /** Says that the person may not have their recovery codes. */
  lacksCodes: boolean;
  /** Says that the list of groups is the screen below. */
  isHome: boolean;
  /** What the person put away; null until it was read. */
  settings: Pick<Settings, 'installHiddenAt' | 'hiddenNotices'> | null;
};

/** The most that stand above a screen at a time. */
const MOST = 2;
const MINUTE = 60_000;
const DAY = 86_400_000;
/** How long a change may take that is just being sent, before anybody has to hear of it. */
const SENDING = 10_000;
/** After what time it is no matter of a moment any more. */
export const LONG = 10 * MINUTE;
/** How long the hint about the Home Screen stays away, and how long a notice is worth reading. */
const INSTALL_AGAIN = 30 * DAY;
const NOTICE_LIFE = 90 * DAY;

/** Says what there is to say, the most important first, and no more than fits. */
export function bannersFor(facts: Facts): Shown[] {
  const { app, update, isKept, isInstalled, hint, isHome, hasSignup, lacksCodes, settings } = facts;
  // Of an app that cannot start, only a newer version is worth a word.
  if (app.phase === 'broken') return update === 'none' ? [] : [{ kind: 'update' }];

  const { unsent, reason, online, time } = app;
  const isReady = app.phase === 'ready';
  const isOut = app.phase === 'signed_out';
  const age = unsent.oldest === null ? 0 : time - unsent.oldest;
  const isLater = online && app.last?.status === 'waiting' && age > LONG;
  const isCutOff = !online || app.last?.status === 'offline';
  // With `ready` there is a button, and nothing is held up until somebody taps it.
  const isHeldUp = update === 'held' || update === 'stuck';
  const isInTab = !isInstalled && unsent.waiting > 0;
  const hiddenAt = settings?.installHiddenAt ?? null;
  const isHidden = hiddenAt !== null && time - hiddenAt < INSTALL_AGAIN;

  const all: (false | Shown)[] = [
    isOut && app.pending && { kind: 'signing_out' },
    isOut && isKept && { kind: 'typed' },
    isOut && !app.pending && !isKept && reason === 'unsure' && { kind: 'unsure' },
    isOut && !isKept && reason === 'expired' && { kind: 'expired' },
    hasSignup && { kind: 'signup' },
    isReady && lacksCodes && { kind: 'codes' },
    app.full && { kind: 'full' },
    app.undropped > 0 && { kind: 'undropped' },
    app.discarded > 0 && { kind: 'discarded' },
    isReady && unsent.nobodys.count > 0 && { kind: 'nobodys' },
    unsent.blocked > 0 && { kind: 'refused' },
    // Why nothing is sent comes before what waits: else a person would mend what is not broken.
    isHeldUp && { kind: 'update' },
    app.last?.status === 'maintenance' && { kind: 'maintenance' },
    isLater && { kind: 'later' },
    unsent.over24h && isCutOff && { kind: 'unsent' },
    // For an update the page has to go, and this asks to keep it open.
    isInTab && !isHeldUp && (!online || age >= SENDING) && { kind: 'only_here' },
    ...(app.config?.notices ?? []).map(
      (notice): false | Shown =>
        settings !== null &&
        !settings.hiddenNotices.includes(notice.id) &&
        time - notice.since <= NOTICE_LIFE && { kind: 'notice', notice },
    ),
    update !== 'none' && !isHeldUp && { kind: 'update' },
    !online && { kind: 'offline' },
  ];
  const shown = all.filter((each) => each !== false);
  // It can wait until there is nothing else to say, and nothing that would stay behind in the browser. Above
  // any other screen it would be in the way of what somebody came to do there.
  const isHint =
    isReady && isHome && settings !== null && hint !== 'none' && unsent.waiting === 0 && !isHidden;
  if (shown.length === 0 && isHint) return [{ kind: 'install' }];
  return shown.slice(0, MOST);
}
