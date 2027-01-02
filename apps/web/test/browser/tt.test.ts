import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import tt from '../../static/tt.js?url';
import { closeFrames, openFrame, runScript, type Frame } from './frame';

/** The part of Trusted Types that these tests call. */
type Policy = Record<'createHTML' | 'createScript' | 'createScriptURL', (text: string) => object>;

const OCR = '/ocr/7.0.0/worker.min.js';
let frame: Frame;
let policy: Policy;

/** Whether a call was refused by the policy; the error comes from the frame, so its class is another. */
function refusal(call: () => unknown): string {
  try {
    call();
  } catch (error) {
    return String(error);
  }
  return 'nothing was refused';
}

beforeEach(async () => {
  frame = await openFrame();
  await runScript(frame, tt);
  // Both engines have Trusted Types. Without them this must fail, or it would prove nothing.
  const { trustedTypes } = frame as unknown as { trustedTypes?: { defaultPolicy: Policy | null } };
  expect(trustedTypes?.defaultPolicy).toBeTruthy();
  policy = trustedTypes?.defaultPolicy as Policy;
});
afterEach(closeFrames);

describe('tt.js', () => {
  const REFUSED = 'TypeError: Pitchkin: a string is not allowed here';

  it.each(['createHTML', 'createScript'] as const)('refuses every string for %s', (name) => {
    expect(frame.__pkCsp).toEqual({});
    expect(refusal(() => policy[name]('<b>a</b>'))).toBe(REFUSED);
    expect(frame.__pkCsp).toEqual({ 'require-trusted-types-for': 1 });
    expect(refusal(() => policy[name](''))).toBe(REFUSED);
    expect(frame.__pkCsp).toEqual({ 'require-trusted-types-for': 2 });
  });

  it('lets one script through, by its whole address', () => {
    const whole = `${location.origin}${OCR}`;
    expect(String(policy.createScriptURL(OCR))).toBe(whole);
    expect(String(policy.createScriptURL(whole))).toBe(whole);
    expect(frame.__pkCsp).toEqual({});
  });

  it.each([
    `${OCR}?x`,
    `${OCR}#x`,
    `https://example.com${OCR}`,
    '/ocr/7.0.0/worker.min.js/',
    '/ocr/7.0.0/../x.js',
    'data:text/javascript,1',
  ])('refuses %s', (address) => {
    expect(refusal(() => policy.createScriptURL(address))).toBe(REFUSED);
    expect(frame.__pkCsp).toEqual({ 'require-trusted-types-for': 1 });
  });

  it('stops innerHTML where the policy asks for Trusted Types, and counts other violations', async () => {
    const meta = frame.document.createElement('meta');
    meta.httpEquiv = 'content-security-policy';
    meta.content = "require-trusted-types-for 'script'; img-src 'none'";
    frame.document.head.append(meta);
    const place = frame.document.createElement('div');
    expect(refusal(() => (place.innerHTML = '<b>a</b>'))).toBe(REFUSED);
    expect(place.childNodes).toHaveLength(0);
    const seen = new Promise((done) =>
      frame.document.addEventListener('securitypolicyviolation', done, { once: true }),
    );
    const image = frame.document.createElement('img');
    image.src = '/x.png';
    frame.document.body.append(image);
    await seen;
    expect(frame.__pkCsp).toEqual({ 'require-trusted-types-for': 1, 'img-src': 1 });
  });
});
