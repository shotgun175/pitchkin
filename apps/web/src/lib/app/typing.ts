// What somebody types into a form is nowhere but on the screen until it is saved, so a page with such a
// form must not load again. This sees to that for every form of the app at once, from the browser's events.
import { tick } from 'svelte';
import { hold } from './update.svelte';

/** What the fields of a form held, by field. Of a password or a code only which change was the last. */
type Values = Map<Element, string>;

/** How often somebody has changed a field that holds a password or a code. */
const changes = new WeakMap<Element, number>();
/** What each form held when somebody first touched it, or when it was saved last. */
const firsts = new WeakMap<HTMLFormElement, Values>();
/** The forms that hold something else than that, each with what lets go of its hold. */
const dirty = new Map<HTMLFormElement, () => void>();
/** The forms into which somebody typed while they were being saved. */
const typedInto = new WeakSet<HTMLFormElement>();
/** Sees when a screen with such a form is left. */
let leaving: MutationObserver | null = null;

/** Reads one field; what nobody types into, such as a button, gives nothing. */
function valueOf(field: Element): string | null {
  if (field instanceof HTMLInputElement) {
    if (['button', 'submit', 'reset', 'image', 'hidden'].includes(field.type)) return null;
    if (field.type === 'checkbox' || field.type === 'radio') return field.checked ? 'on' : '';
    if (field.dataset['secret'] !== undefined && field.value !== '')
      return String(changes.get(field) ?? 0);
    return field.value;
  }
  if (field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)
    return field.value;
  return null;
}

/** Reads all fields of a form. */
function valuesOf(form: HTMLFormElement): Values {
  const values: Values = new Map();
  for (const field of form.elements) {
    const value = valueOf(field);
    if (value !== null) values.set(field, value);
  }
  return values;
}

/** Finds the form that an event is about. */
function formOf({ target }: Event): HTMLFormElement | null {
  return target instanceof Element ? target.closest('form') : null;
}

/** Lets go of a form. */
function letGoOf(form: HTMLFormElement): void {
  dirty.get(form)?.();
  dirty.delete(form);
  if (dirty.size > 0) return;
  leaving?.disconnect();
  leaving = null;
}

/** Keeps the page while a form holds something that is not saved. */
function look(form: HTMLFormElement): void {
  const first = firsts.get(form);
  // A field that came later began empty, as far as anybody knows.
  const isChanged = [...valuesOf(form)].some(
    ([field, value]) => value !== (first?.get(field) ?? ''),
  );
  if (!isChanged) letGoOf(form);
  else if (!dirty.has(form)) dirty.set(form, hold('typing'));
  if (dirty.size === 0 || leaving !== null) return;
  leaving = new MutationObserver(() => {
    for (const each of [...dirty.keys()]) if (!each.isConnected) letGoOf(each);
  });
  leaving.observe(document.documentElement, { childList: true, subtree: true });
}

/** Holds the page for every form that somebody types into, until the function that it gives is called. */
export function watchForms(): () => void {
  const over = new AbortController();
  const listen = (what: string, tell: (form: HTMLFormElement) => void): void =>
    addEventListener(
      what,
      (event) => {
        const form = formOf(event);
        if (form !== null) tell(form);
      },
      { signal: over.signal, capture: true, passive: true },
    );
  // A phone gives no focus to a box that is only tapped, and a password manager fills in without a key.
  for (const what of ['pointerdown', 'focusin', 'keydown', 'beforeinput'])
    listen(what, (form) => {
      if (!firsts.has(form)) firsts.set(form, valuesOf(form));
    });
  addEventListener(
    'input',
    ({ target }) => {
      if (target instanceof HTMLInputElement) changes.set(target, (changes.get(target) ?? 0) + 1);
    },
    { signal: over.signal, capture: true, passive: true },
  );
  for (const what of ['input', 'change'])
    listen(what, (form) => {
      typedInto.add(form);
      look(form);
    });
  return () => {
    over.abort();
    for (const form of [...dirty.keys()]) letGoOf(form);
  };
}

/**
 * Makes the handler that a form is sent with. The page is kept until the action has ended, so that what was
 * typed is on the disk before it can go. After that nothing in the form is unsaved any more, but for what
 * was typed meanwhile. When the action gives `false`, or rejects, it was not saved, and stays held.
 */
export function submits(
  action: (event: SubmitEvent) => Promise<unknown>,
): (event: SubmitEvent) => Promise<void> {
  return async (event) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const letGo = hold('typing');
    const sent = valuesOf(form);
    typedInto.delete(form);
    try {
      if ((await action(event)) === false) return;
      // Svelte empties the fields a moment after the action did.
      await tick();
      firsts.set(form, typedInto.has(form) ? sent : valuesOf(form));
      look(form);
    } finally {
      letGo();
    }
  };
}
