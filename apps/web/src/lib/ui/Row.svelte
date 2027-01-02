<script lang="ts">
  import type { Snippet } from 'svelte';
  import { t } from '../i18n/index.svelte.ts';
  import Busy from './Busy.svelte';
  import Icon from './Icon.svelte';
  import { takeFocus } from './press.ts';

  type Props = {
    href?: string | undefined;
    /** For what is no screen of the app: it opens beside the app, which may have no way back from it. */
    isOutside?: boolean;
    onclick?: () => void;
    /** While what it does is under way: it ignores taps. */
    busy?: boolean;
    leading?: Snippet;
    children: Snippet;
    trailing?: Snippet | undefined;
  };
  const {
    href,
    isOutside = false,
    onclick,
    busy = false,
    leading,
    children,
    trailing,
  }: Props = $props();

  function press(event: MouseEvent & { currentTarget: HTMLElement }): void {
    if (busy) {
      event.preventDefault();
      return;
    }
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
  {#if busy}<span class="busy"><Busy /></span>
  {:else if isOutside}
    <!-- Whoever hears the page gets in words what the icon says to the others. -->
    <span class="more" role="img" aria-label={t('ui.outside')}><Icon name="outside" /></span>
  {:else if href !== undefined}<span class="more"><Icon name="forward" /></span>{/if}
{/snippet}

{#if href !== undefined}
  <!-- ui-lint href target rel: the caller holds the address to the same rule, and the others are written here -->
  <a
    class="row"
    href={busy ? undefined : href}
    target={isOutside ? '_blank' : undefined}
    rel={isOutside ? 'noopener noreferrer' : undefined}
    role={busy ? 'link' : undefined}
    tabindex={busy ? 0 : undefined}
    aria-busy={busy || undefined}
    aria-disabled={busy || undefined}
    onclick={press}>{@render inside()}</a
  >
{:else if onclick}
  <button
    class="row"
    type="button"
    aria-busy={busy || undefined}
    aria-disabled={busy || undefined}
    onclick={press}>{@render inside()}</button
  >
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

  [aria-busy] {
    cursor: default;
  }

  /* An amount that a person owes can be read on this color too. */
  :is(a, button):active:not([aria-busy]) {
    background: var(--bg);
  }

  /* The card around it cuts off what stands out. */
  .row:focus-visible {
    outline-offset: -3px;
    border-radius: var(--radius-control);
  }

  .leading,
  .busy,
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

  /* An icon and its words, such as "Not sent yet"; a sentence stays one text. */
  .trailing > :global(small:has(> svg)) {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
  }

  .busy {
    color: var(--text2);
  }

  .more {
    margin-inline-end: -6px;
    color: var(--text2);
  }
</style>
