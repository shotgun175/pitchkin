// The notices of this phone: turned on and off by a tap, and kept right by themselves. Three places know of
// a subscription: the browser, the server and the settings of the app. They come apart when the server
// changes its key, when the browser drops the service worker, or when the phone passes to somebody else.
import type { SyncConfig } from '@pitchkin/engine';
import { isApplePhone, isInstalled } from '../app/device';
import { webLock } from '../app/lock';
import { closeNotices, within } from '../app/wipe';
import type { Settings } from '../db/defaults';
import type { SettingsStore } from '../db/settings';
import type { Identity, Lock, Transport } from '../sync';
import { reconcilePush, shortName, subscriptionBody } from './reconcile';

/**
 * What became of a tap that turns the notices on. After `on` and `offline` the choice is kept, and the server
 * hears of it as soon as it can be reached. After every other answer the notices are off. After `not_yet` that
 * is because the phone still has the address of whoever was here before, and cannot end it without a network.
 */
export type NoticesAnswer =
  'on' | 'offline' | 'not_yet' | 'denied' | 'dismissed' | 'unsupported' | 'install_first';

/** What the notices need of the browser. */
export type PushBrowser = {
  /** Says that this is a tab on an iPhone or iPad, where only the installed app gets notices. */
  isAppleTab: () => boolean;
  /** What the person allows; null where the browser has no notices. */
  permission: () => NotificationPermission | null;
  /** Asks the person. */
  ask: () => Promise<NotificationPermission>;
  /** Closes the notices of the app that are shown. */
  clear: () => Promise<void>;
  /** The subscriptions of the app's service worker; null when there is no worker in time. */
  manager: () => Promise<PushManager | null>;
};

/** What the notices need of the app. */
export type PushPorts = {
  browser: PushBrowser;
  settings: () => Pick<SettingsStore, 'all' | 'set'>;
  send: Transport['send'];
  /** Who is here now. */
  who: () => Identity | null;
  isOnline: () => boolean;
};

/** How long to wait for a service worker that is only being installed. */
const PATIENCE = 10_000;
/** The lock of whoever changes the subscription, which all tabs share. */
const PUSH_LOCK = 'pitchkin-push';
const PATH = '/api/push/subscription';
/** What the settings hold when nobody has been asked. */
const UNASKED = { notices: 'unasked', pushFor: null } as const satisfies Partial<Settings>;

/** The browser that the app runs in. */
export const realBrowser: PushBrowser = {
  isAppleTab: () => isApplePhone() && !isInstalled(),
  permission: () =>
    'serviceWorker' in navigator &&
    typeof PushManager !== 'undefined' &&
    typeof Notification !== 'undefined'
      ? Notification.permission
      : null,
  ask: () => Notification.requestPermission(),
  clear: closeNotices,
  manager: () =>
    within(PATIENCE, navigator.serviceWorker.ready).then(
      ({ pushManager }) => pushManager,
      () => null,
    ),
};

/** Whom the notices are for: an account, or one guest, whom only the device tells from another. */
export const pushOwner = ({ account, tag }: Identity): string => account ?? `guest:${tag}`;

/** Reads a public key as the server writes it. */
const bytesOf = (key: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(key.replaceAll('-', '+').replaceAll('_', '/')), (sign) =>
    sign.charCodeAt(0),
  );

/** The fingerprint that the server gives a public key: the short name of the key as text. */
export function keyFingerprint(key: ArrayBuffer): Promise<string> {
  const text = btoa(String.fromCharCode(...new Uint8Array(key)));
  return shortName(text.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''));
}

/** The fingerprint of the key that a subscription was made with; null when the browser does not say. */
async function fingerprintOf(subscription: PushSubscription | null): Promise<string | null> {
  const key = subscription?.options.applicationServerKey ?? null;
  return key === null ? null : keyFingerprint(key);
}

/** Says whether a browser refused because nobody has just tapped. */
const wantsTap = (error: unknown): boolean => (error as Error).name === 'NotAllowedError';

/** How a request ended: `down` when the server could not say, `left` when somebody else came. */
type Sent = 'ok' | 'offline' | 'down' | 'invalid' | 'left';

/** Says whether the server has to be asked again: it never heard of it, or could do nothing with it. */
const isUnheard = (sent: Sent): boolean => sent === 'offline' || sent === 'down';

/** Turns the notices of this phone on and off, and keeps the server and the browser the same. */
export class PushNotices {
  private readonly p: PushPorts;
  private readonly lock: Lock = webLock;
  /** Says that `settle` has something to do, once the server has said what it knows of this session. */
  isDue = true;
  /**
   * Counts the beginnings and the ends of choices in this tab: what the server said before the last of them says
   * nothing of it.
   */
  choices = 0;

  /** Creates it; nothing is asked before a tap. */
  constructor(p: PushPorts) {
    this.p = p;
  }

  /** Says whether the person who is here gets notices on this phone. */
  isOn({ notices, pushFor }: Pick<Settings, 'notices' | 'pushFor'>): boolean {
    const me = this.p.who();
    const isTheirs = me !== null && pushFor === pushOwner(me);
    return notices === 'on' && isTheirs && this.p.browser.permission() === 'granted';
  }

  /** What the browser says of the notices, for the diagnostics; `fp` names the key they are made with. */
  async state(): Promise<{ permission: NotificationPermission | null; fp: string | null }> {
    const { browser } = this.p;
    const permission = browser.permission();
    const manager = permission === null ? null : await browser.manager();
    return { permission, fp: await fingerprintOf((await manager?.getSubscription()) ?? null) };
  }

  /**
   * Turns the notices on. A browser asks the person only in answer to a tap, so call it from one, with
   * nothing to wait for in between.
   *
   * @param key The public key of the server; null when the phone has not heard of it yet.
   */
  async turnOn(key: string | null): Promise<NoticesAnswer> {
    const { browser } = this.p;
    if (browser.isAppleTab()) return 'install_first';
    if (browser.permission() === null) return 'unsupported';
    const permission = await browser.ask();
    if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'dismissed';
    return this.choose(() => this.begin(key));
  }

  /**
   * Turns the notices off. The server hears of it first: some push services go on taking messages for a
   * phone that has unsubscribed, so nothing else would ever tell it.
   *
   * @returns Whether all is done; if not, `settle` does the rest.
   */
  async turnOff(): Promise<boolean> {
    return this.choose(async () => {
      const me = this.p.who();
      if (me === null) return true;
      const settings = this.p.settings();
      const { pushFor } = await settings.all();
      // As in `begin`: with this choice stored the address of the last person would pass for theirs.
      if (pushFor !== pushOwner(me) && !(await this.endLast())) {
        this.isDue = true;
        return false;
      }
      await settings.set({ notices: 'off', pushFor: pushOwner(me) });
      const sent = await this.request(me, 'DELETE');
      // Before the browser is asked, which may fail as well.
      if (isUnheard(sent)) this.isDue = true;
      const manager = await this.p.browser.manager();
      await (await manager?.getSubscription())?.unsubscribe();
      return !isUnheard(sent);
    });
  }

  /** Does what the person chose, while no other tab is at the notices. */
  private async choose<T>(work: () => Promise<T>): Promise<T> {
    const counted = async (): Promise<T> => {
      this.choices += 1;
      try {
        return await work();
      } finally {
        // A round that began meanwhile may still be answered from before.
        this.choices += 1;
      }
    };
    // Whoever waits for a lock gets it, so this is never 'taken'.
    return (await this.lock.run(PUSH_LOCK, counted)) as T;
  }

  /**
   * Compares what the browser, the server and the settings say, and mends what is not right. It asks the
   * person nothing, and leaves a phone alone on which nobody chose anything.
   *
   * @param cfg What a sync has just said of the session that is here now.
   * @param since The number of choices when that sync began.
   * @returns False when it has to be done again: there was no network or no service worker yet, the server
   *   was down, the address of the last person could not be ended, or the person chose something meanwhile.
   */
  async settle(cfg: SyncConfig, since = this.choices): Promise<boolean> {
    const { browser } = this.p;
    // On an iPhone Safari has the session of the installed app, but not its settings: what it sends would
    // turn the notices of the app off.
    if (browser.isAppleTab() || browser.permission() === null) return true;
    return (await this.lock.run(PUSH_LOCK, async () =>
      since === this.choices ? this.mend(cfg) : false,
    )) as boolean;
  }

  /** Subscribes for the first time, or anew, and has the server know. */
  private async begin(key: string | null): Promise<NoticesAnswer> {
    const me = this.p.who();
    if (me === null) return 'dismissed';
    const settings = this.p.settings();
    const choice = { notices: 'on', pushFor: pushOwner(me) } as const;
    const manager = await this.p.browser.manager();
    if (manager === null) return 'unsupported';
    // Whose address there is comes first, also before the key: with the choice stored, it would pass for theirs.
    const { pushFor } = await settings.all();
    if (pushFor !== choice.pushFor && !(await this.endLast())) {
      this.isDue = true;
      return this.p.isOnline() ? 'unsupported' : 'not_yet';
    }
    if (key === null) return this.wait(choice);
    let subscription: PushSubscription;
    try {
      const there = await manager.getSubscription();
      if ((await fingerprintOf(there)) !== (await shortName(key))) await there?.unsubscribe();
      subscription = await this.subscribe(manager, key);
    } catch (error) {
      // An iPhone may find that the tap was too long ago. The next one finds the permission given.
      if (wantsTap(error)) return 'dismissed';
      return this.p.isOnline() ? 'unsupported' : this.wait(choice);
    }
    await settings.set(choice);
    // What the server has is not known here, so an address that it refuses may leave an older one there.
    const sent = await this.put(me, subscription, true);
    if (isUnheard(sent)) this.isDue = true;
    if (sent === 'left') return 'dismissed';
    // It was refused for good, whether the server has heard the rest or not.
    if ((await settings.all()).notices !== 'on') return 'unsupported';
    return sent === 'offline' ? 'offline' : 'on';
  }

  /** Keeps a choice that nothing can be done about yet. */
  private async wait(choice: Partial<Settings>): Promise<'offline'> {
    await this.p.settings().set(choice);
    this.isDue = true;
    return 'offline';
  }

  /**
   * Ends what the phone has of the last person: the server may still write to this address about them, so
   * nobody else may take it over, and what is on the lock screen is theirs too.
   *
   * @returns Whether the address is gone.
   */
  private async endLast(): Promise<boolean> {
    const { browser } = this.p;
    try {
      const manager = await browser.manager();
      if (manager === null) return false;
      await (await manager.getSubscription())?.unsubscribe();
      return true;
    } catch {
      return false;
    } finally {
      // Last, because until then another one may come.
      await browser.clear().catch(() => undefined);
    }
  }

  /** Does the work of `settle`. */
  private async mend(cfg: SyncConfig): Promise<boolean> {
    const settings = this.p.settings();
    const me = this.p.who();
    const { notices, pushFor } = await settings.all();
    if (me === null || (notices === 'unasked' && pushFor === null)) return true;
    const { browser } = this.p;
    const manager = await browser.manager();
    if (manager === null) return false;
    if (pushFor !== pushOwner(me)) {
      // Until the address is gone the settings have to say whose it is.
      const isGone = await this.endLast();
      if (isGone) await settings.set(UNASKED);
      return isGone;
    }
    const { subscribed } = cfg.push;
    // The choice was given up while the server could not hear of it.
    if (notices === 'unasked') return !isUnheard(await this.giveUp(me, subscribed));
    const there = await manager.getSubscription();
    // Where the browser does not say which key it has, making a new one at every start would be worse.
    const keyFp = (await fingerprintOf(there)) ?? cfg.vapid.fp;
    const wanted = notices === 'on' && browser.permission() === 'granted';
    const known = there === null ? null : { endpoint: there.endpoint, keyFp };
    let sent: Sent = 'ok';
    switch (await reconcilePush(cfg, known, wanted)) {
      case 'send':
        if (there !== null) sent = await this.put(me, there, subscribed);
        break;
      case 'resubscribe': {
        await there?.unsubscribe();
        const next = await this.subscribeAgain(manager, cfg.vapid.key);
        // The browser wants a tap: the switch shows off until the next one.
        sent = await (next === null ? this.giveUp(me, subscribed) : this.put(me, next, subscribed));
        break;
      }
      case 'clear':
        sent = await this.request(me, 'DELETE');
        break;
      default:
    }
    return !isUnheard(sent);
  }

  /**
   * Takes back a choice that this browser cannot keep. The server must not go on writing to an address that
   * is gone, so the settings say whose it was until it has heard.
   *
   * @param isSubscribed Says that the server has an address, or may have one.
   */
  private async giveUp(me: Identity, isSubscribed: boolean): Promise<Sent> {
    const settings = this.p.settings();
    await settings.set({ notices: 'unasked' });
    const sent = isSubscribed ? await this.request(me, 'DELETE') : 'ok';
    if (!isUnheard(sent)) await settings.set(UNASKED);
    return sent;
  }

  /** Subscribes with a key of the server. */
  private subscribe(manager: PushManager, key: string): Promise<PushSubscription> {
    return manager.subscribe({ userVisibleOnly: true, applicationServerKey: bytesOf(key) });
  }

  /** Subscribes without a tap; null when the browser wants one, and then the next tap does it. */
  private async subscribeAgain(
    manager: PushManager,
    key: string,
  ): Promise<PushSubscription | null> {
    try {
      return await this.subscribe(manager, key);
    } catch (error) {
      if (!wantsTap(error)) throw error;
      return null;
    }
  }

  /**
   * Has the server know a subscription. One that it never takes is given up.
   *
   * @param isSubscribed Says that the server has an address, or may have one.
   */
  private async put(
    me: Identity,
    subscription: PushSubscription,
    isSubscribed: boolean,
  ): Promise<Sent> {
    const { endpoint, keys } = subscription.toJSON();
    const body = subscriptionBody({
      endpoint: endpoint ?? '',
      keys: { p256dh: keys?.['p256dh'] ?? '', auth: keys?.['auth'] ?? '' },
    });
    const sent = await this.request(me, 'PUT', body);
    if (sent !== 'invalid') return sent;
    // Where the browser fails too, `turnOn` ends it: from now on nobody knows whose it is.
    await subscription.unsubscribe().catch(() => undefined);
    const heard = await this.giveUp(me, isSubscribed);
    return isUnheard(heard) ? heard : sent;
  }

  /**
   * Sends a request for whoever it is about. The choice of the person outlives a refusal: a guest may be in
   * no group for now, or the server may have had enough for a day, and the next start sends it again.
   */
  private async request(me: Identity, method: 'PUT' | 'DELETE', body?: unknown): Promise<Sent> {
    const now = this.p.who();
    if (now?.tag !== me.tag || now.account !== me.account) return 'left';
    const reply = await this.p.send({
      method,
      path: PATH,
      ...(body === undefined ? {} : { body }),
    });
    if (reply.kind === 'offline') return 'offline';
    if (reply.kind === 'ended') return 'left';
    if (reply.kind === 'blocked') return 'down';
    if (reply.kind === 'ok') return 'ok';
    const { code } = reply;
    if (code === 'maintenance' || code === 'internal') return 'down';
    return code === 'invalid' ? 'invalid' : 'ok';
  }
}
