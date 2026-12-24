import type { SyncConfig } from '@pitchkin/engine';
import { shortName } from '../../../src/lib/push/reconcile';
import type { PushBrowser } from '../../../src/lib/push/browser';

/** The public key of the server: a point of 65 bytes, and its fingerprint worked out with another tool. */
export const KEY =
  'BAAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8gISIjJCUmJygpKissLS4vMDEyMzQ1Njc4OTo7PD0-Pw';
/** Another one. */
export const NEXT_KEY = `${KEY.slice(0, -2)}AA`;

/** Reads base64url. */
const bytes = (text: string): ArrayBuffer =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))
    .buffer;

/** The part of a browser that has to do with notices. All tabs of a phone share one. */
export class FakePush {
  /** All that the browser was asked for, in order; a test adds the requests to it. */
  readonly log: string[] = [];
  isAppleTab = false;
  hasWorker = true;
  /** Null for a browser without notices. */
  permission: NotificationPermission | null = 'default';
  /** What the person says when they are asked. */
  answer: NotificationPermission = 'granted';
  /** What a new subscription fails with. */
  failure: DOMException | null = null;
  /** Says that the browser does not tell which key a subscription has. */
  isSilent = false;
  /** What the end of a subscription fails with. */
  stuck: DOMException | null = null;
  /** How many notices stand on the lock screen. */
  shown = 0;
  endpoint: string | null = null;
  private key = KEY;
  private made = 0;

  /** Gives the browser a subscription from before. */
  has(key = KEY): string {
    this.key = key;
    this.made += 1;
    this.endpoint = `https://push.example.com/${this.made}`;
    return this.endpoint;
  }

  /** What the server says of this phone when it holds an address, or none. */
  async config(endpoint: string | null, key = KEY): Promise<SyncConfig> {
    const fp = await shortName(key);
    const ep = endpoint === null ? null : await shortName(endpoint);
    return {
      vapid: { key, fp },
      push: { fp, subscribed: endpoint !== null, ep },
      min_version: '0.0.0',
      notices: [],
    };
  }

  /** What the app sees of it. */
  get browser(): PushBrowser {
    return {
      isAppleTab: () => this.isAppleTab,
      permission: () => this.permission,
      ask: () => {
        this.log.push('ask');
        this.permission = this.answer;
        return Promise.resolve(this.answer);
      },
      clear: () => {
        this.shown = 0;
        return Promise.resolve();
      },
      manager: () => Promise.resolve(this.hasWorker ? (this.manager as PushManager) : null),
    };
  }

  private readonly manager: Pick<PushManager, 'getSubscription' | 'subscribe'> = {
    getSubscription: () => Promise.resolve(this.endpoint === null ? null : this.current()),
    subscribe: (options) => {
      const { userVisibleOnly, applicationServerKey } = options as {
        userVisibleOnly: boolean;
        applicationServerKey: Uint8Array;
      };
      const text = btoa(String.fromCharCode(...applicationServerKey));
      const key = text.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
      this.log.push(
        `subscribe ${key === KEY ? 'key' : 'next key'}${userVisibleOnly ? '' : ' unseen'}`,
      );
      if (this.failure !== null) return Promise.reject(this.failure);
      if (this.endpoint !== null && key !== this.key)
        return Promise.reject(new DOMException('another key', 'InvalidStateError'));
      if (this.endpoint === null) this.has(key);
      return Promise.resolve(this.current());
    },
  };

  private current(): PushSubscription {
    const endpoint = this.endpoint ?? '';
    return {
      endpoint,
      options: { applicationServerKey: this.isSilent ? null : bytes(this.key) },
      toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: () => {
        if (this.stuck !== null) return Promise.reject(this.stuck);
        this.log.push('unsubscribe');
        this.endpoint = null;
        return Promise.resolve(true);
      },
    } as unknown as PushSubscription;
  }
}
