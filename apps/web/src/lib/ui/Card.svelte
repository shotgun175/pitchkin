<script lang="ts">
  import type { Snippet } from 'svelte';

  type Props = {
    title?: string;
    /** For a card that holds rows, which reach to its edges. */
    rows?: boolean;
    children: Snippet;
  };
  const { title, rows = false, children }: Props = $props();
</script>

<section class:rows>
  {#if title !== undefined}<h2>{title}</h2>{/if}
  {@render children()}
</section>

<style>
  section {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    min-width: 0;
    padding: var(--space-4);
    border: 1px solid var(--line);
    border-radius: var(--radius-card);
    background: var(--card);
    overflow-wrap: anywhere;
  }

  .rows {
    gap: 0;
    padding: 0;
    overflow: hidden;
  }

  .rows h2 {
    padding: var(--space-4) var(--space-4) var(--space-2);
  }

  section > :global(:is(p, ul, ol)) {
    margin: 0;
  }

  .rows > :global(:is(ul, ol)) {
    padding: 0;
    list-style: none;
  }
</style>
