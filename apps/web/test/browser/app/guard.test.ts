import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { guardCodes } from '../../../src/lib/app/guard';
import { Leave, type Go } from '../../../src/lib/app/leave.svelte';
import { opened, type Link } from '../../../src/lib/app/links';
import { hold, isHeld } from '../../../src/lib/app/update.svelte';
import { until } from '../db/names';
import LeaveHost from '../fixtures/LeaveHost.svelte';

const GROUP: Link = {
  ...{ kind: 'group', id: '0199f2a0-0000-7000-a000-000000000001', secret: 'k'.repeat(22) },
};
const INVITE: Link = { kind: 'invite', id: 'owner', secret: 'x'.repeat(43) };
const at = (path: string): { url: URL } => ({ url: new URL(path, location.origin) });

let leave: Leave;
let letGo: () => void;
const go = vi.fn<Go>();
const cancel = vi.fn();
/** Takes a way from the screen of the invite, as the router does. */
const takes = (path: string | null, willUnload = false): void =>
  guardCodes(
    { from: at('/i/owner'), to: path === null ? null : at(path), willUnload, cancel },
    leave,
  );

beforeEach(() => {
  leave = new Leave();
  leave.start(go);
  leave.arrived();
  letGo = hold('codes');
});
afterEach(() => {
  letGo();
  leave.stay();
  opened.clear();
  go.mockReset();
  cancel.mockReset();
});

describe('a way that leads from the recovery codes', () => {
  it('is stopped, and taken only when the person agrees', () => {
    // The browser has changed the address already when it goes back, and puts it right later.
    takes(location.pathname);
    expect(cancel).toHaveBeenCalledOnce();
    expect(leave.asks).toBe(true);
    leave.stay();
    expect(go).not.toHaveBeenCalled();
    takes('/you');
    leave.agree();
    expect(go.mock.calls).toEqual([['/you']]);
  });

  it('says what would be lost', async () => {
    await render(LeaveHost, { leave });
    takes('/you');
    await expect
      .element(page.getByText('Your recovery codes are shown only here, and only now.'))
      .toBeVisible();
  });

  it('is not asked about while the person is on it, or once the codes are saved', async () => {
    let arrive = (): void => undefined;
    go.mockReturnValue(new Promise<void>((done) => (arrive = done)));
    takes('/you');
    leave.agree();
    takes('/you');
    expect(cancel).toHaveBeenCalledOnce();
    arrive();
    await until(() => !isHeld('leaving'));
    letGo();
    takes('/you');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('is left to the question of the browser when the page is closed', () => {
    takes(null, true);
    takes('/you', true);
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(leave.asks).toBe(false);
  });

  it('is not a way at all when the same invite is opened once more', () => {
    opened.put(INVITE);
    takes('/i/owner');
    expect(cancel).toHaveBeenCalledOnce();
    expect(leave.asks).toBe(false);
    expect(opened.link).toBeNull();
  });

  it('keeps the link of a group that it leads to', () => {
    opened.put(GROUP);
    takes(`/g/${GROUP.id}`);
    leave.agree();
    expect(go.mock.calls).toEqual([[`/g/${GROUP.id}`]]);
    expect(opened.link).toEqual(GROUP);
  });
});
