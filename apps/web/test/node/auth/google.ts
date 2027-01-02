import type { Answer, Sent } from './web';
import { tokenOf } from './web';

const EMAIL_PATH = 'https://identity.example.com/v1/accounts:';
const TOKEN_PATH = 'https://token.example.com/v1/token';
/** The addresses of the stand-in for the sign-in service. */
export const CONFIG = {
  key: 'demo',
  identity: 'https://identity.example.com/v1',
  token: 'https://token.example.com/v1',
};

type User = { uid: string; password: string; isVerified: boolean };

/** A sign-in service with its logins, which answers like the real one over the web. */
export class FakeGoogle {
  readonly users = new Map<string, User>();
  /** The emails that were asked for, and the logins that were deleted. */
  readonly mails: { email: string; locale: string }[] = [];
  readonly deleted: string[] = [];
  /** Answers in place of the service, by the name of the call. */
  instead: Partial<Record<string, Answer>> = {};
  private made = 0;
  private tokens = 0;

  /** Makes a login. */
  add(email: string, password: string, isVerified = false): User {
    this.made += 1;
    const user = { uid: `uid-${this.made}`, password, isVerified };
    this.users.set(email, user);
    return user;
  }

  /** The person taps the link in the email. */
  confirm(email: string): void {
    const user = this.users.get(email);
    if (user !== undefined) user.isVerified = true;
  }

  /** Answers a request, or gives null for one that is not for it. */
  answer({ url, body, init }: Sent): Answer | null {
    const [path = ''] = url.split('?');
    const isToken = path === TOKEN_PATH;
    if (!isToken && !path.startsWith(EMAIL_PATH)) return null;
    const what = isToken ? 'token' : path.slice(EMAIL_PATH.length);
    const { instead } = this;
    if (instead[what] !== undefined) return instead[what];
    if (isToken) {
      const [, uid] = (new URLSearchParams(body).get('refresh_token') ?? '').split(':');
      const user = this.byUid(uid);
      if (user === undefined) return refuse('USER_NOT_FOUND');
      const { idToken, refreshToken } = this.login(user);
      return { json: { id_token: idToken, refresh_token: refreshToken, user_id: uid } };
    }
    const said = JSON.parse(body) as Record<string, string>;
    const { email = '', password = '', idToken = '' } = said;
    if (what === 'signUp') {
      if (this.users.has(email)) return refuse('EMAIL_EXISTS');
      return { json: this.login(this.add(email, password)) };
    }
    if (what === 'signInWithPassword') {
      const user = this.users.get(email);
      if (user?.password !== password) return refuse('INVALID_LOGIN_CREDENTIALS');
      return { json: this.login(user) };
    }
    const uid = subjectOf(idToken);
    const [address] = [...this.users].find(([, user]) => user.uid === uid) ?? [];
    if (address === undefined) return refuse('USER_NOT_FOUND');
    if (what === 'sendOobCode') {
      const { 'X-Firebase-Locale': locale = '' } = init.headers as Record<string, string>;
      this.mails.push({ email: address, locale });
    } else {
      this.deleted.push(uid);
      this.users.delete(address);
    }
    return { json: {} };
  }

  private byUid(uid: string | undefined): User | undefined {
    return [...this.users.values()].find((user) => user.uid === uid);
  }

  private login({ uid, isVerified }: User): Record<string, string> {
    this.tokens += 1;
    const idToken = tokenOf({ sub: uid, email_verified: isVerified, n: this.tokens });
    return { idToken, refreshToken: `refresh:${uid}:${this.tokens}`, localId: uid };
  }
}

/** Refuses as the real service does. */
export const refuse = (message: string): Answer => ({
  status: 400,
  json: { error: { code: 400, message } },
});

/** Whose token it is. */
export const subjectOf = (token: string): string =>
  (
    JSON.parse(atob((token.split('.')[1] ?? '').replaceAll('-', '+').replaceAll('_', '/'))) as {
      sub: string;
    }
  ).sub;
