// The notices of this phone: turned on and off by a tap, and kept right by themselves. Three places know of
// a subscription: the browser, the server and the settings of the app. They come apart when the server
// changes its key, when the browser drops the service worker, or when the phone passes to somebody else.
import type { SyncConfig } from '@pitchkin/engine';
import { isApplePhone, isInstalled } from '../app/device';
import { webLock } from '../app/lock';
import { within } from '../app/wipe';
import type { Settings } from '../db/defaults';
import type { SettingsStore } from '../db/settings';
import type { Identity, Lock, Transport } from '../sync';
import { reconcilePush, shortName, subscriptionBody } from './reconcile';

/**
 * What became of a tap that turns the notices on. After `offline` the choice is kept, and the server hears
 * of it as soon as there is a network. After every answer but these two the notices are off.
 */
export type NoticesAnswer =
  'on' | 'offline' | 'denied' | 'dismissed' | 'unsupported' | 'install_first';

/** What the notices need of the browser. */
export type PushBrowser = {
  /** Says that this is a tab on an iPhone or iPad, where only the installed app gets notices. */
  isAppleTab: () => boolean;
  /** What the person allows; null where the browser has no notices. */
  permission: () => NotificationPermission | null;
  /** Asks the person. */
  ask: () => Promise<NotificationPermission>;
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
  manager: () =>
    within(PATIENCE, navigator.serviceWorker.ready).then(
      ({ pushManager }) => pushManager,
      () => null,
    ),
};

/** Whom the notices are for: an account, or whoever is a guest on this phone. */
export const pushOwner = ({ account }: Identity): string => account ?? 'guest';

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

/** How a request ended: `left` when somebody else came before it was sent. */
type Sent = 'ok' | 'offline' | 'invalid' | 'left';

/** Turns the notices of this phone on and off, and keeps the server and the browser the same. */
export class PushNotices {
  private readonly p: PushPorts;
  private readonly lock: Lock = webLock;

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
    return (await this.lock.run(PUSH_LOCK, () => this.begin(key))) as NoticesAnswer;
  }

  /**
   * Turns the notices off. The server hears of it first: some push services go on taking messages for a
   * phone that has unsubscribed, so nothing else would ever tell it.
   *
   * @returns Whether the server knows; if not, `settle` tells it.
   */
  async turnOff(): Promise<boolean> {
    return (await this.lock.run(PUSH_LOCK, async () => {
      const me = this.p.who();
      if (me === null) return true;
      await this.p.settings().set({ notices: 'off', pushFor: pushOwner(me) });
      const sent = await this.request(me, 'DELETE');
      const manager = await this.p.browser.manager();
      await (await manager?.getSubscription())?.unsubscribe();
      return sent !== 'offline';
    })) as boolean;
  }

  /**
   * Compares what the browser, the server and the settings say, and mends what is not right. It asks the
   * person nothing, and leaves a phone alone on which nobody chose anything.
   *
   * @param cfg What a sync has just said of the session that is here now.
   * @returns False when it has to be done again, because there was no network or no service worker yet.
   */
  async settle(cfg: SyncConfig): Promise<boolean> {
    const { browser } = this.p;
    // On an iPhone Safari has the session of the installed app, but not its settings: what it sends would
    // turn the notices of the app off.
    if (browser.isAppleTab() || browser.permission() === null) return true;
    return (await this.lock.run(PUSH_LOCK, () => this.mend(cfg))) as boolean;
  }

  /** Subscribes for the first time, or anew, and has the server know. */
  private async begin(key: string | null): Promise<NoticesAnswer> {
    const me = this.p.who();
    if (me === null) return 'dismissed';
    const settings = this.p.settings();
    const choice = { notices: 'on', pushFor: pushOwner(me) } as const;
    const manager = await this.p.browser.manager();
    if (manager === null) return 'unsupported';
    if (key === null) {
      await settings.set(choice);
      return 'offline';
    }
    let subscription: PushSubscription;
    try {
      const there = await manager.getSubscription();
      const fp = await fingerprintOf(there);
      const { pushFor } = await settings.all();
      // The server may still write to the address of whoever was here before.
      const isTheirs = pushFor === choice.pushFor && fp === (await shortName(key));
      if (!isTheirs) await there?.unsubscribe();
      subscription = await this.subscribe(manager, key);
    } catch (error) {
      // An iPhone may find that the tap was too long ago. The next one finds the permission given.
      if (wantsTap(error)) return 'dismissed';
      if (this.p.isOnline()) return 'unsupported';
      await settings.set(choice);
      return 'offline';
    }
    await settings.set(choice);
    const sent = await this.put(me, subscription);
    if (sent === 'ok') return 'on';
    return sent === 'offline' ? 'offline' : sent === 'left' ? 'dismissed' : 'unsupported';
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
    const there = await manager.getSubscription();
    if (pushFor !== pushOwner(me)) {
      // The server may still write to this address about the last account, so nobody else may take it over.
      await there?.unsubscribe();
      await settings.set(UNASKED);
      return true;
    }
    // Where the browser does not say which key it has, making a new one at every start would be worse.
    const keyFp = (await fingerprintOf(there)) ?? cfg.vapid.fp;
    const wanted = notices === 'on' && browser.permission() === 'granted';
    const known = there === null ? null : { endpoint: there.endpoint, keyFp };
    let sent: Sent = 'ok';
    switch (await reconcilePush(cfg, known, wanted)) {
      case 'send':
        if (there !== null) sent = await this.put(me, there);
        break;
      case 'resubscribe': {
        await there?.unsubscribe();
        const next = await this.subscribeAgain(manager, cfg.vapid.key);
        if (next !== null) sent = await this.put(me, next);
        // The switch shows off now, and the server must not go on writing to an address that is gone.
        else if (cfg.push.subscribed) sent = await this.request(me, 'DELETE');
        break;
      }
      case 'clear':
        sent = await this.request(me, 'DELETE');
        break;
      default:
    }
    return sent !== 'offline';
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
      await this.p.settings().set(UNASKED);
      return null;
    }
  }

  /** Has the server know a subscription. One that it never takes is given up. */
  private async put(me: Identity, subscription: PushSubscription): Promise<Sent> {
    const { endpoint, keys } = subscription.toJSON();
    const body = subscriptionBody({
      endpoint: endpoint ?? '',
      keys: { p256dh: keys?.['p256dh'] ?? '', auth: keys?.['auth'] ?? '' },
    });
    const sent = await this.request(me, 'PUT', body);
    if (sent === 'invalid') {
      await this.p.settings().set(UNASKED);
      await subscription.unsubscribe();
    }
    return sent;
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
    return reply.kind === 'problem' && reply.code === 'invalid' ? 'invalid' : 'ok';
  }
}
