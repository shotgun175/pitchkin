import { ACCOUNT_EVENT_KINDS, SECURITY_ALERT_KINDS } from '@pitchkin/engine';
import { HOSTILE_TEXT } from '@pitchkin/testkit';
import { describe, expect, it } from 'vitest';
import { withoutTurns } from '../../../src/lib/i18n/format';
import { NOTICE_LOCALES, noticeFor } from '../../../src/lib/sw/notice';
import { LANGUAGES } from '../i18n/languages';

const LABEL = 'Safari on iPhone';
const alert = (e: string, l: unknown = LABEL): object => ({ v: 1, k: 'security', e, l });
const PLAIN = { title: 'Pitchkin', body: 'New activity in Pitchkin', tag: 'activity', path: '/' };
/** An amount: a digit beside a sign of a currency. */
const AMOUNT = /\d\s*\p{Sc}|\p{Sc}\s*\d/u;

describe('the notice of a push message', () => {
  it('has its own text for each kind of alert, in each language', () => {
    expect(NOTICE_LOCALES).toEqual(LANGUAGES);
    for (const locale of NOTICE_LOCALES) {
      const notices = SECURITY_ALERT_KINDS.map((kind) => noticeFor(alert(kind), locale));
      expect(notices.map(({ tag }) => tag)).toEqual(
        SECURITY_ALERT_KINDS.map((kind) => `security-${kind}`),
      );
      const bodies = notices.map(({ body }) => body);
      expect(new Set([...bodies, noticeFor(null, locale).body]).size).toBe(bodies.length + 1);
      for (const { title, body, path } of notices) {
        expect({ title, path }).toEqual({ title: 'Pitchkin', path: '/activity' });
        // Only the look at an email is of the owner, whose phone is nobody's business.
        expect(body.includes(LABEL)).toBe(
          body !== bodies[SECURITY_ALERT_KINDS.indexOf('email.revealed')],
        );
        expect(body).not.toMatch(AMOUNT);
      }
    }
    expect(noticeFor(alert('device.signin'), 'en').body).toBe(
      `New sign-in on \u2068${LABEL}\u2069. Not you? Open Pitchkin and check.`,
    );
  });

  it('sends nobody whom the same event signed out to a screen that is closed to them', () => {
    const says = (kind: string): string => noticeFor(alert(kind), 'en').body;
    // Whoever changed the password did it on another phone, and the old one opens nothing any more.
    expect(says('password.changed')).toBe(
      `Your password was changed on \u2068${LABEL}\u2069. Not you? Sign in with your passkey or a recovery code and check.`,
    );
    for (const kind of ['password.changed', 'devices.signout_all', 'deactivated'])
      expect(says(kind)).not.toContain('Open Pitchkin');
  });

  it('gives the owner the code of what is wrong', () => {
    expect(noticeFor({ v: 1, k: 'owner', m: 'budget_90' }, 'en')).toEqual({
      title: 'Pitchkin',
      body: 'Pitchkin needs a look: \u2068budget_90\u2069',
      tag: 'owner',
      path: '/',
    });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a text', 'text'],
    ['a number', 7],
    ['a list', [1]],
    ['an empty object', {}],
    ['an event that alarms nobody', alert('profile.changed')],
    ['an event that does not exist', alert('device.stolen')],
    ['a name of every object', alert('constructor')],
    ['an alert with no device', { v: 1, k: 'security', e: 'device.signin' }],
    ['a device that is no text', alert('device.signin', { raw: 'x' })],
    ['an owner message with no code', { v: 1, k: 'owner' }],
    ['a later version', { ...alert('device.signin'), v: 2 }],
    ['a later version of an owner message', { v: 2, k: 'owner', m: 'x' }],
    ['a kind of a later version', { v: 1, k: 'group', g: 'x', path: 'https://evil.example' }],
  ])('says that there is something new for %s', (_what, payload) => {
    expect(noticeFor(payload, 'en')).toEqual(PLAIN);
    const { body, ...rest } = noticeFor(payload, 'en-XA');
    expect(rest).toEqual({ title: 'Pitchkin', tag: 'activity', path: '/' });
    expect(body).not.toBe(PLAIN.body);
  });

  it('knows every event that alarms somebody, and no other', () => {
    const known = ACCOUNT_EVENT_KINDS.filter((e) => noticeFor(alert(e), 'en').tag !== 'activity');
    expect([...known].sort()).toEqual([...SECURITY_ALERT_KINDS].sort());
  });

  it.each(HOSTILE_TEXT.map(({ what, text }) => [what, text] as const))(
    'holds the name of a device apart: %s',
    (_what, text) => {
      for (const payload of [alert('device.signin', text), { v: 1, k: 'owner', m: text }]) {
        const { body, title, path, tag } = noticeFor(payload, 'en');
        const [before = '', after = ''] = noticeFor(
          'k' in payload && payload.k === 'owner'
            ? { ...payload, m: '|' }
            : alert('device.signin', '|'),
          'en',
        ).body.split('|');
        expect(body).toBe(before + withoutTurns(text) + after);
        expect([before.at(-1), after[0]]).toEqual(['\u2068', '\u2069']);
        expect(`${title}${path}${tag}`).toMatch(
          /^Pitchkin\/(?:activitysecurity-device\.signin|owner)$/,
        );
      }
    },
  );

  it('adds no amount of its own to a name that has one', () => {
    const { body } = noticeFor(alert('device.signin', 'Sam owes me $40'), 'en');
    expect(body.replace('Sam owes me $40', '')).not.toMatch(AMOUNT);
  });
});
