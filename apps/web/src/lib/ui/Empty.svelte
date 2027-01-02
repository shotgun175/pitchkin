<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';

  type Props = {
    icon?: IconName;
    title: string;
    children?: Snippet;
    action?: Snippet;
  };
  const { icon, title, children, action }: Props = $props();
</script>

<div class="empty">
  {#if icon}<span class="sign"><Icon name={icon} /></span>{/if}
  <h2>{title}</h2>
  {#if children}<div class="words">{@render children()}</div>{/if}
  {#if action}<div class="action">{@render action()}</div>{/if}
</div>

<style>
  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-6) var(--space-4);
    overflow-wrap: anywhere;
    text-align: center;
  }

  .sign {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    margin-block-end: var(--space-2);
    border-radius: 50%;
    background: var(--tint);
    color: var(--accent);
  }

  .words {
    max-width: 22em;
    color: var(--text2);
  }

  .words > :global(p) {
    margin: 0;
  }

  .action {
    max-width: 100%;
    margin-block-start: var(--space-3);
  }
</style>
