<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import { takeFocus } from './press.ts';

  type Props = {
    href?: string;
    onclick?: () => void;
    leading?: Snippet;
    children: Snippet;
    trailing?: Snippet;
  };
  const { href, onclick, leading, children, trailing }: Props = $props();

  function press(event: MouseEvent & { currentTarget: HTMLElement }): void {
    takeFocus(event);
    onclick?.();
  }
</script>

{#snippet inside()}
  {#if leading}<span class="leading">{@render leading()}</span>{/if}
  <span class="middle">
    <span class="main">{@render children()}</span>
    {#if trailing}<span class="trailing">{@render trailing()}</span>{/if}
  </span>
  {#if href !== undefined}<span class="more"><Icon name="forward" /></span>{/if}
{/snippet}

{#if href !== undefined}
  <!-- ui-lint href: the caller holds it to the same rule -->
  <a class="row" {href} onclick={press}>{@render inside()}</a>
{:else if onclick}
  <button class="row" type="button" onclick={press}>{@render inside()}</button>
{:else}
  <div class="row">{@render inside()}</div>
{/if}

<style>
  .row {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    box-sizing: border-box;
    width: 100%;
    min-height: 60px;
    margin: 0;
    padding: var(--space-2) var(--space-4);
    border: 0;
    border-radius: 0;
    background: transparent;
    color: var(--text);
    line-height: 1.35;
    text-align: start;
    text-decoration: none;
  }

  .row:not(:first-child),
  :global(li:not(:first-child)) > .row {
    border-block-start: 1px solid var(--line);
  }

  a,
  button {
    cursor: pointer;
    touch-action: manipulation;
  }

  a:active,
  button:active {
    background: var(--tint);
  }

  /* The card around it cuts off what stands out. */
  .row:focus-visible {
    outline-offset: -3px;
    border-radius: var(--radius-control);
  }

  .leading,
  .more {
    flex: none;
  }

  /* With large text what stands at the end goes below the name instead of squeezing it. */
  .middle {
    display: flex;
    flex: 1 1 0;
    flex-wrap: wrap;
    align-items: center;
    gap: 2px var(--space-3);
    min-width: 0;
  }

  /* Name asks how many letters fit in here. */
  .main {
    container-type: inline-size;
    flex: 1 1 7rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .trailing {
    flex: 0 1 auto;
    min-width: 0;
    color: var(--text2);
    overflow-wrap: anywhere;
  }

  .more {
    margin-inline-end: -6px;
    color: var(--text2);
  }
</style>
