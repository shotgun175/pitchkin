<script lang="ts">
  import { getContext, setContext, tick, untrack, type Snippet } from 'svelte';
  import { keepFocus } from '../app/page.ts';
  import { withPairs } from '../i18n/format.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Icon from './Icon.svelte';

  type Props = {
    /** The only thing that opens and closes the sheet. */
    open: boolean;
    title: string;
    /** Says that the title is a name that a person typed. */
    raw?: boolean;
    /** Called when a person wants it closed. The caller sets open to false, or keeps it open while it saves. */
    onclose: () => void;
    /** May hold another Sheet, for a question about what this one does. */
    children: Snippet;
    actions?: Snippet;
  };
  const { open, title, raw = false, onclose, children, actions }: Props = $props();
  const id = $props.id();

  /** Two taps in a row are meant for what opened the sheet, not for what then lies under the finger. */
  const DEAF = 400;
  // i18n-lint words: the name of the context
  const SHEET = 'sheet';
  const outer = getContext<{ readonly open: boolean } | undefined>(SHEET);
  /** A sheet inside another one is never there alone: the page would be dead below what nobody sees. */
  const visible = $derived(open && (outer?.open ?? true));
  /** Whether it is on the page already: what opens later stands on top. */
  let up = $state(false);
  setContext(SHEET, {
    get open() {
      return visible && up;
    },
  });

  let dialog: HTMLDialogElement | undefined = $state();
  /** Lies on the lower edge of the last thing in the sheet. */
  let end: HTMLElement | undefined = $state();
  /** Whether there is more below what can be seen. */
  let goesOn = $state(false);
  let hears = false;
  /** When it opened, by the clock of the events. */
  let openedAt = 0;
  /** Whether a tap began on the page behind, so that marking a text and letting go outside closes nothing. */
  let outside = false;

  $effect(() => {
    if (!visible) {
      if (!dialog?.open) return;
      dialog.close();
      // Here open is still true only if the sheet around this one went away.
      untrack(() => {
        if (open) onclose();
      });
      // What was done here may take the button away that opened it, now or when the page hears of it.
      return keepFocus();
    }
    const shown = dialog;
    const opener = document.activeElement;
    shown?.showModal();
    up = true;
    hears = false;
    // eslint-disable-next-line no-restricted-properties -- events carry this clock, not the time of day
    openedAt = performance.now();
    const timer = setTimeout(() => (hears = true), DEAF);
    return () => {
      clearTimeout(timer);
      up = false;
      // A caller may take the sheet off the page while it is open, and then the browser gives nothing back.
      if (shown?.isConnected) return;
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
      keepFocus();
    };
  });

  // The browser tells it for each reason there is: a scroll, a turn of the phone, larger text, more words.
  $effect(() => {
    if (!visible || dialog === undefined || end === undefined) return;
    const watch = new IntersectionObserver(
      (all) => (goesOn = all.at(-1)?.isIntersecting === false),
      { root: dialog },
    );
    watch.observe(end);
    return () => {
      watch.disconnect();
      goesOn = false;
    };
  });

  function cancel(event: Event): void {
    // A file field inside sends one too. One that cannot be prevented ends in closed().
    if (event.target !== dialog || !event.cancelable) return;
    event.preventDefault();
    onclose();
  }

  /** Follows a browser that closed the sheet by itself, as Chromium does for a second Escape. */
  async function closed(): Promise<void> {
    if (!visible || dialog?.open !== false) return;
    onclose();
    await tick();
    if (visible && dialog?.open === false) dialog.showModal();
  }

  /** Stops a tap that comes too early; a press of the keyboard is always meant. */
  function early(event: MouseEvent): void {
    // On a busy phone the timer comes late, but the browser took note of when the finger was there. The timer is
    // for a browser that takes no good note.
    if (hears || event.detail === 0 || event.timeStamp - openedAt >= DEAF) return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<!-- The browser keeps the focus inside, and gives it back when the dialog closes. -->
<dialog
  bind:this={dialog}
  aria-labelledby={id}
  oncancel={cancel}
  onclose={closed}
  onmousedowncapture={early}
  onclickcapture={early}
  onpointerdown={(event) => (outside = event.target === dialog)}
  onclick={(event) => {
    if (outside && event.target === dialog) onclose();
  }}
>
  <div class="inside">
    <!-- The focus starts here, so that a screen reader reads what this is before what can be done. -->
    <!-- svelte-ignore a11y_autofocus -->
    <h2 {id} tabindex="-1" autofocus><bdi data-raw={raw || undefined}>{withPairs(title)}</bdi></h2>
    <button type="button" aria-label={t('ui.close')} onclick={() => onclose()}
      ><Icon name="close" /></button
    >
    <div class="content">{@render children()}</div>
    {#if actions}<div class="actions">{@render actions()}</div>{/if}
    <span class="end" bind:this={end}></span>
    {#if goesOn}<span class="below"></span>{/if}
  </div>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: 100%;
    max-width: 560px;
    max-height: calc(100vh - var(--sai-top) - 24px);
    max-height: calc(100dvh - var(--sai-top) - 24px);
    margin: auto auto 0;
    padding: 0;
    border: 0;
    border-block-start: 1px solid var(--line);
    border-radius: var(--radius-card) var(--radius-card) 0 0;
    background: var(--card);
    /* Dims the page behind. ::backdrop cannot read the colors on every phone. */
    box-shadow: 0 0 0 200vmax color-mix(in srgb, var(--onSpark) 55%, transparent);
    color: var(--text);
    overflow: hidden auto;
    overscroll-behavior: contain;
    /* What gets the focus scrolls to a place below the cross and above the shade. */
    scroll-padding-block: calc(44px + var(--space-4))
      calc(var(--space-2) + max(32px, var(--sai-bottom)));
  }

  dialog[open] {
    animation: rise 0.22s ease-out;
  }

  dialog::backdrop {
    background: transparent;
  }

  :global(html:has(dialog[open])) {
    overflow: hidden;
  }

  @keyframes rise {
    from {
      transform: translateY(48px);
    }
  }

  .inside {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    padding: var(--space-3) max(var(--space-4), var(--sai-right))
      calc(var(--space-4) + var(--sai-bottom)) max(var(--space-4), var(--sai-left));
  }

  /* The cross stands before the title, which scrolls away: with large text it may fill the phone. */
  button {
    position: sticky;
    z-index: 1;
    inset-block-start: var(--space-2);
    display: grid;
    order: -1;
    flex: none;
    align-self: flex-end;
    place-items: center;
    width: 44px;
    height: 44px;
    /* It takes no room of its own. It stands at the edge of the text, and never goes under the notch. */
    margin-block-end: calc(-44px - var(--space-3));
    margin-inline-end: calc(-1 * max(0px, 12px - var(--sai-right)));
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--card);
    color: var(--text2);
    cursor: pointer;
  }

  button:active {
    background: var(--tint);
  }

  h2 {
    min-width: 0;
    padding-block: 7px;
    padding-inline-end: 44px;
    overflow-wrap: anywhere;
  }

  h2:focus-visible {
    outline: none;
  }

  .content {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .content > :global(p) {
    margin: 0;
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-block-start: var(--space-2);
  }

  /* Neither of the two takes any room. */
  .end {
    flex: none;
    height: 1px;
    margin-block-start: calc(-1px - var(--space-3));
  }

  /* A sheet that is cut between two lines would look as if it ended there. */
  .below {
    position: sticky;
    inset-block-end: 0;
    flex: none;
    height: 32px;
    margin-block-start: calc(-32px - var(--space-3));
    margin-inline: calc(-1 * max(var(--space-4), var(--sai-left)))
      calc(-1 * max(var(--space-4), var(--sai-right)));
    background: linear-gradient(transparent, color-mix(in srgb, var(--control) 22%, transparent));
    pointer-events: none;
  }

  /* Whoever chooses the colors for all pages gets no shade from the browser. */
  @media (forced-colors: active) {
    .below {
      box-sizing: border-box;
      border-block-end: 2px solid;
    }
  }
</style>
