import { userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchForms } from '../../../src/lib/app/typing';
import { isHeld } from '../../../src/lib/app/update.svelte';
import { until } from '../db/names';
import BillForm from '../fixtures/BillForm.svelte';
import SecretForm from '../fixtures/SecretForm.svelte';

let stop: () => void = () => undefined;
beforeEach(() => (stop = watchForms()));
afterEach(() => stop());

const isTyping = (): boolean => isHeld('typing');
/** Lets the browser tell what it has to tell. */
const calm = (): Promise<void> => new Promise((done) => setTimeout(done, 30));
/** An action that a test ends when it wants to. */
function later(): { save: () => Promise<unknown>; end: (answer?: unknown) => void } {
  let end: (answer?: unknown) => void = () => undefined;
  const answer = new Promise<unknown>((done) => (end = done));
  return { save: () => answer, end };
}

describe('a form', () => {
  it('keeps the page while it holds something else than it opened with', async () => {
    const screen = await render(BillForm, { name: 'Lunch' });
    const what = screen.getByLabelText('What');
    await userEvent.click(what);
    expect(isTyping()).toBe(false);
    await userEvent.type(what, 's');
    expect(isTyping()).toBe(true);
    await userEvent.type(what, '{Backspace}');
    expect(isTyping()).toBe(false);
    await userEvent.fill(what, '');
    expect(isTyping()).toBe(true);
    await userEvent.fill(what, 'Lunch');
    expect(isTyping()).toBe(false);
  });

  it('counts every kind of field, also one that is only tapped', async () => {
    const screen = await render(BillForm);
    const box = screen.getByRole('checkbox');
    await userEvent.click(box);
    expect(isTyping()).toBe(true);
    await userEvent.click(box);
    expect(isTyping()).toBe(false);
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'rent');
    expect(isTyping()).toBe(true);
    await userEvent.selectOptions(screen.getByLabelText('Kind'), 'food');
    expect(isTyping()).toBe(false);
    await userEvent.fill(screen.getByLabelText('Note'), 'a');
    await userEvent.fill(screen.getByLabelText('What'), 'b');
    await userEvent.fill(screen.getByLabelText('Note'), '');
    expect(isTyping()).toBe(true);
    await userEvent.fill(screen.getByLabelText('What'), '');
    expect(isTyping()).toBe(false);
  });

  it('is held when something fills it in that nobody touched', async () => {
    const screen = await render(BillForm);
    const what = screen.getByLabelText('What').element() as HTMLInputElement;
    what.value = 'Dinner';
    what.dispatchEvent(new Event('input', { bubbles: true }));
    expect(isTyping()).toBe(true);
  });

  it('lets go when its screen is left', async () => {
    const screen = await render(BillForm);
    await userEvent.fill(screen.getByLabelText('What'), 'Dinner');
    expect(isTyping()).toBe(true);
    await screen.unmount();
    await until(() => !isTyping());
  });

  it('lets go only when the last of two such screens is left', async () => {
    const screens = [await render(BillForm), await render(BillForm)] as const;
    for (const { container } of screens) {
      const field = container.querySelector('textarea');
      if (field === null) throw new Error('no_field');
      await userEvent.fill(field, 'a');
    }
    // The other way round the field that loses the focus would look at its form once more.
    await screens[1].unmount();
    await calm();
    expect(isTyping()).toBe(true);
    await screens[0].unmount();
    await until(() => !isTyping());
  });

  it('keeps no copy of a password or a code, and knows all the same when one is typed', async () => {
    const texts: unknown[] = [];
    // The tools of the test read the fields too, and keep what they read.
    const set: (this: Map<unknown, unknown>, ...what: [unknown, unknown]) => unknown =
      Map.prototype.set;
    const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (
      this: Map<unknown, unknown>,
      ...what
    ) {
      if (/lib\/app\/typing/.test(new Error().stack ?? '')) texts.push(what[1]);
      return set.apply(this, what) as Map<unknown, unknown>;
    });
    try {
      let save = later();
      const screen = await render(SecretForm, { save: () => save.save() });
      const password = screen.getByLabelText('Password', { exact: true });
      const code = screen.getByLabelText('Code');
      // The phone fills in the password before anybody touches the form.
      await userEvent.click(code);
      expect(isTyping()).toBe(false);
      await userEvent.type(password, 'x');
      expect(isTyping()).toBe(true);
      // Also while its text can be read.
      await userEvent.click(screen.getByRole('button', { name: 'Show' }));
      await userEvent.type(password, 'y');
      await userEvent.type(code, 'ABCD');
      await userEvent.click(screen.getByRole('button', { name: 'Send' }));
      // What is typed while the form is sent is not saved with it.
      await userEvent.type(password, 'z');
      save.end();
      await calm();
      expect(isTyping()).toBe(true);
      save = later();
      await userEvent.click(screen.getByRole('button', { name: 'Send' }));
      save.end();
      await until(() => !isTyping());
      expect(texts.filter((one) => /filled|AB?C?D?/.test(String(one)) && one !== 'Ana')).toEqual(
        [],
      );
      expect(texts).toContain('Ana');
    } finally {
      spy.mockRestore();
    }
  });

  it('says nothing of a field that belongs to no form', async () => {
    const screen = await render(BillForm);
    await userEvent.fill(screen.getByLabelText('Search'), 'Dinner');
    expect(isTyping()).toBe(false);
  });
});

describe('a form that is sent', () => {
  it('keeps the page until its action has ended', async () => {
    const { save, end } = later();
    const screen = await render(BillForm, { save });
    await userEvent.fill(screen.getByLabelText('What'), 'Dinner');
    await userEvent.click(screen.getByRole('button'));
    await calm();
    expect(isTyping()).toBe(true);
    end();
    await until(() => !isTyping());
  });

  it('keeps it also when nobody typed anything', async () => {
    const { save, end } = later();
    const screen = await render(BillForm, { save });
    await userEvent.click(screen.getByRole('button'));
    expect(isTyping()).toBe(true);
    end();
    await until(() => !isTyping());
  });

  it('stays held when it was not saved', async () => {
    const screen = await render(BillForm, { save: () => Promise.resolve(false) });
    await userEvent.fill(screen.getByLabelText('What'), 'Dinner');
    await userEvent.click(screen.getByRole('button'));
    await calm();
    expect(isTyping()).toBe(true);
  });

  it('begins anew with what it holds then, empty or not', async () => {
    const answers = ['empty', 'kept'];
    const screen = await render(BillForm, { save: () => Promise.resolve(answers.shift()) });
    const what = screen.getByLabelText('What');
    await userEvent.fill(what, 'Dinner');
    await userEvent.click(screen.getByRole('button'));
    await until(() => !isTyping());
    await expect.element(what).toHaveValue('');
    await userEvent.fill(what, 'Taxi');
    expect(isTyping()).toBe(true);
    await userEvent.fill(what, '');
    expect(isTyping()).toBe(false);
    await userEvent.fill(what, 'Hotel');
    await userEvent.click(screen.getByRole('button'));
    await until(() => !isTyping());
    await userEvent.fill(what, 'Hotels');
    expect(isTyping()).toBe(true);
    await userEvent.fill(what, 'Hotel');
    expect(isTyping()).toBe(false);
  });

  it('stays held for what was typed while it was being saved', async () => {
    const { save, end } = later();
    const screen = await render(BillForm, { save });
    const what = screen.getByLabelText('What');
    await userEvent.fill(what, 'Dinner');
    await userEvent.click(screen.getByRole('button'));
    await userEvent.fill(what, 'Dinner for two');
    end();
    await calm();
    expect(isTyping()).toBe(true);
    await userEvent.fill(what, 'Dinner');
    expect(isTyping()).toBe(false);
  });
});
