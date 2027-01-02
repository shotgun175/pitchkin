import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepFocus } from '../../../src/lib/app/page';
import { find } from '../ui/look';

describe('the focus, when a part of the screen goes', () => {
  let stop: () => void;
  const one = (id: string): HTMLElement => find(document.body, `#${id}`);
  /** Lets the page notice what has changed. */
  const moment = (): Promise<void> => new Promise((done) => setTimeout(done, 50));
  beforeEach(() => {
    document.body.innerHTML =
      '<main><h1 id="title" tabindex="-1">Trip</h1><button id="a">A</button><button id="b">B</button></main>';
    one('a').focus();
    stop = keepFocus();
  });
  afterEach(() => {
    stop();
    document.body.innerHTML = '';
  });

  it('goes to the heading when what had it is gone', async () => {
    one('a').remove();
    await moment();
    expect(document.activeElement).toBe(one('title'));
  });

  it('stays where somebody has gone meanwhile', async () => {
    one('b').focus();
    one('a').remove();
    await moment();
    expect(document.activeElement).toBe(one('b'));
  });

  it('stays while what has it is there', async () => {
    one('b').remove();
    await moment();
    expect(document.activeElement).toBe(one('a'));
  });
});
