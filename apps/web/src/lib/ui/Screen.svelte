<script lang="ts">
  import type { Snippet } from 'svelte';
  import { withPairs } from '../i18n/format.ts';
  import { t } from '../i18n/index.svelte.ts';
  import Icon from './Icon.svelte';

  type Props = {
    title?: string;
    /** Says that the title is a name that a person typed. */
    raw?: boolean;
    /** The route that the arrow before the title leads to. */
    back?: string;
    /** What the arrow does instead, on a screen that is a step of another one. */
    onback?: () => void;
    children: Snippet;
    /** For a screen above the bar of the tabs. */
    tabs?: boolean;
  };
  const { title, raw = false, back, onback, children, tabs = false }: Props = $props();
</script>

<main class:tabs>
  {#if title !== undefined || back !== undefined || onback !== undefined}
    <header>
      {#if back !== undefined}
        <!-- ui-lint href: the caller holds it to the same rule -->
        <a href={back} aria-label={t('ui.back')}><Icon name="back" /></a>
      {:else if onback !== undefined}
        <button type="button" aria-label={t('ui.back')} onclick={() => onback()}
          ><Icon name="back" /></button
        >
      {/if}
      <!-- A new screen moves the focus here. -->
      {#if title !== undefined}<h1 tabindex="-1">
          <bdi data-raw={raw || undefined}>{withPairs(title)}</bdi>
        </h1>{/if}
    </header>
  {/if}
  {@render children()}
</main>

<style>
  main {
    display: flex;
    flex-direction: column;
    gap: var(--space-4);
    box-sizing: border-box;
    width: 100%;
    max-width: calc(560px + var(--sai-left) + var(--sai-right));
    /* Below banners the frame gives it what is left of the page, and nothing covers its top. */
    flex: 1 0 auto;
    min-height: var(--screen, 100vh);
    min-height: var(--screen, 100dvh);
    margin: 0 auto;
    padding: calc(var(--space-4) + var(--over, var(--sai-top)))
      max(var(--space-4), var(--sai-right)) calc(var(--space-5) + var(--sai-bottom))
      max(var(--space-4), var(--sai-left));
    overflow-wrap: anywhere;
  }

  .tabs {
    padding-block-end: calc(var(--space-5) + var(--tabs) + var(--sai-bottom));
  }

  /* What gets the focus scrolls to a place that neither the bar of the tabs nor the phone covers. */
  :global(html:has(main)) {
    scroll-padding: calc(var(--space-2) + var(--sai-top)) 0 calc(var(--space-2) + var(--sai-bottom));
  }

  :global(html:has(main.tabs)) {
    scroll-padding-block-end: calc(var(--space-3) + var(--tabs) + var(--sai-bottom));
  }

  main > :global(p) {
    margin: 0;
  }

  /* A heading stands closer to what it is for than to what is above it. */
  main > :global(h2:not(:first-child)) {
    margin-block: var(--space-2) calc(-1 * var(--space-1));
  }

  header {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    gap: 0;
  }

  /* Large text leaves too little room for a word beside the arrow, and the title goes below it. */
  h1 {
    flex: 1 1 6em;
    min-width: 0;
    padding-block: 3px;
  }

  h1:focus-visible {
    outline: none;
  }

  a,
  button {
    display: grid;
    flex: none;
    place-items: center;
    width: 44px;
    height: 44px;
    margin-inline-end: -6px;
    /* The arrow stands at the edge of the text, and its place never goes under the notch. */
    margin-inline-start: calc(-1 * max(0px, 14px - var(--sai-left)));
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: inherit;
    cursor: pointer;
  }

  a:active,
  button:active {
    background: var(--tint);
  }
</style>
