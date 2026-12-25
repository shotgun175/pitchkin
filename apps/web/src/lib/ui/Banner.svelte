<script lang="ts">
  import type { Snippet } from 'svelte';
  import Button from './Button.svelte';
  import Icon from './Icon.svelte';
  import Live from './Live.svelte';
  import { takeFocus } from './press.ts';

  type Props = {
    tone: 'info' | 'warn' | 'danger';
    action?: { label: string; run: () => void; busy?: boolean } | undefined;
    children: Snippet;
  } & (
    | { ondismiss: () => void; dismissLabel: string }
    | { ondismiss?: undefined; dismissLabel?: undefined }
  );
  const { tone, ondismiss, dismissLabel, action, children }: Props = $props();
  /** The sign tells the tones apart for a person who does not see the colors. */
  const ICON = { info: 'info', warn: 'warning', danger: 'error' } as const;

  function dismiss(event: MouseEvent & { currentTarget: HTMLElement }): void {
    takeFocus(event);
    ondismiss?.();
  }
</script>

<div class="banner" data-tone={tone}>
  <span class="sign"><Icon name={ICON[tone]} /></span>
  <div class="words"><Live role={tone === 'danger' ? 'alert' : 'status'} {children} /></div>
  {#if ondismiss}
    <button type="button" aria-label={dismissLabel} onclick={dismiss}><Icon name="close" /></button>
  {/if}
  {#if action}
    <div class="action">
      <Button kind="quiet" busy={action.busy ?? false} onclick={action.run}>{action.label}</Button>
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

  button:active {
    color: var(--text2);
  }
</style>
