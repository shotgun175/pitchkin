<script lang="ts">
  import type { Snippet } from 'svelte';
  import Busy from './Busy.svelte';
  import { takeFocus } from './press.ts';

  type Props = {
    kind?: 'main' | 'quiet' | 'spark' | 'danger';
    busy?: boolean;
    disabled?: boolean;
    /** Makes it a link. */
    href?: string;
    /** Has the link saved as a file with this name, instead of opened. */
    download?: string;
    type?: 'button' | 'submit';
    onclick?: (event: MouseEvent) => void;
    children: Snippet;
  };
  const {
    kind = 'main',
    busy = false,
    disabled = false,
    href,
    download,
    type = 'button',
    onclick,
    children,
  }: Props = $props();

  function press(event: MouseEvent & { currentTarget: HTMLElement }): void {
    if (busy || disabled) {
      event.preventDefault();
      return;
    }
    takeFocus(event);
    onclick?.(event);
  }
</script>

{#snippet inside()}
  <!-- The words stay while it is busy, unseen, so that it keeps its width and its name. -->
  <span class="words">{@render children()}</span>
  {#if busy}<span class="busy"><Busy /></span>{/if}
{/snippet}

{#if href === undefined}
  <!-- A busy one stays reachable: turning it off would take the focus from the person who pressed it. -->
  <button
    {type}
    {disabled}
    data-kind={kind}
    aria-busy={busy || undefined}
    aria-disabled={busy || undefined}
    onclick={press}>{@render inside()}</button
  >
{:else}
  <!-- Without its address a link leads nowhere. It stays the same one, so a busy one keeps the focus. -->
  <!-- ui-lint href download: the caller holds it to the same rule -->
  <a
    href={busy || disabled ? undefined : href}
    {download}
    role={busy || disabled ? 'link' : undefined}
    tabindex={busy ? 0 : undefined}
    data-kind={kind}
    data-off={disabled || undefined}
    aria-busy={busy || undefined}
    aria-disabled={busy || disabled || undefined}
    onclick={press}>{@render inside()}</a
  >
{/if}

<style>
  button,
  a {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    min-width: 44px;
    min-height: 48px;
    margin: 0;
    padding: 10px 20px;
    border: 1.5px solid transparent;
    border-radius: var(--radius-control);
    font-weight: 600;
    line-height: 1.3;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
    touch-action: manipulation;
  }

  .words {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .busy {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  [aria-busy] {
    cursor: default;
  }

  [aria-busy] .words {
    opacity: 0;
  }

  [data-kind='main'] {
    background: var(--button);
    color: var(--onButton);
  }

  [data-kind='main']:active {
    background: var(--buttonPress);
  }

  [data-kind='quiet'] {
    border-color: currentcolor;
    background: transparent;
    color: var(--accent);
  }

  [data-kind='quiet']:active {
    background: var(--tint);
    box-shadow: inset 0 0 0 1px currentcolor;
  }

  [data-kind='spark'] {
    border-color: var(--sparkEdge);
    background: var(--spark);
    color: var(--onSpark);
  }

  [data-kind='spark']:active {
    background: var(--sparkPress);
  }

  [data-kind='danger'] {
    background: var(--dangerButton);
    color: var(--onDanger);
  }

  [data-kind='danger']:active {
    background: var(--dangerPress);
  }

  button:disabled,
  [data-off] {
    border-color: transparent;
    background: var(--sunk);
    box-shadow: none;
    color: var(--text2);
    cursor: default;
  }
</style>
