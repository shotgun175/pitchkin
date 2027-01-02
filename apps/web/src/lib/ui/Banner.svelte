<script lang="ts">
  import type { Snippet } from 'svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import { keepFocus } from '../app/page.ts';
  import { takeFocus } from './press.ts';

  type Props = {
    tone: 'info' | 'warn' | 'danger';
    /** A link is less loud than a button, for what nobody has to do. */
    action?: { label: string; run: () => void; busy?: boolean; isLink?: boolean } | undefined;
    children: Snippet;
  } & (
    | { ondismiss: () => void; dismissLabel: string }
    | { ondismiss?: undefined; dismissLabel?: undefined }
  );
  const { tone, ondismiss, dismissLabel, action, children }: Props = $props();
  /** The sign tells the tones apart for a person who does not see the colors. */
  const ICON = { info: 'info', warn: 'warning', danger: 'error' } as const;

  type Tap = MouseEvent & { currentTarget: HTMLElement };
  function dismiss(event: Tap): void {
    takeFocus(event);
    keepFocus();
    ondismiss?.();
  }
  /** What the button does may take the banner away, and the button with it. */
  function act(): void {
    keepFocus();
    action?.run();
  }
  function actOnLink(event: Tap): void {
    takeFocus(event);
    act();
  }
</script>

<div class="banner" data-tone={tone}>
  <span class="sign"><Icon name={ICON[tone]} /></span>
  <div class="words"><Live role={tone === 'danger' ? 'alert' : 'status'} {children} /></div>
  {#if ondismiss}
    <button type="button" aria-label={dismissLabel} onclick={dismiss}><Icon name="close" /></button>
  {/if}
  {#if action?.isLink}
    <button type="button" class="link" onclick={actOnLink}>{action.label}</button>
  {:else if action}
    <div class="action">
      <Button kind="quiet" busy={action.busy ?? false} onclick={act}>{action.label}</Button>
    </div>
  {/if}
</div>

<style>
  .banner {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    align-items: start;
    gap: var(--space-3);
    padding: var(--space-3) var(--space-4);
    /* Seen only where a person chose the colors, and backgrounds go. */
    border: 1px solid transparent;
    border-radius: var(--radius-card);
    background: var(--tint);
    color: var(--text);
    line-height: 1.4;
  }

  [data-tone='warn'] {
    background: var(--warn);
  }

  [data-tone='danger'] {
    background: var(--danger);
  }

  .sign {
    color: var(--accent);
  }

  [data-tone='warn'] .sign {
    color: var(--text);
  }

  [data-tone='danger'] .sign {
    color: var(--owe);
  }

  .words {
    overflow-wrap: anywhere;
  }

  .words :global(p) {
    margin: 0;
  }

  .action {
    grid-column: 2 / -1;
  }

  button {
    display: grid;
    place-items: center;
    width: 44px;
    height: 44px;
    margin: -10px -12px -10px 0;
    padding: 0;
    border: 0;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--text);
    cursor: pointer;
  }

  /* Its place reaches from the words to the edge of the banner, so that the finger finds it. */
  .link {
    grid-column: 2;
    justify-self: start;
    width: auto;
    min-width: 44px;
    height: auto;
    min-height: 44px;
    margin: calc(-1 * var(--space-3)) 0;
    place-items: center start;
    color: var(--accent);
    font: inherit;
    font-weight: 600;
    text-align: start;
    text-decoration: underline;
    text-underline-offset: 3px;
  }

  button:active {
    color: var(--text2);
  }
</style>
