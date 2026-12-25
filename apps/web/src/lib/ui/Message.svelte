<script lang="ts">
  import type { Snippet } from 'svelte';
  import Icon from './Icon.svelte';
  import type { IconName } from './icons.ts';
  import Screen from './Screen.svelte';

  type Props = {
    icon: IconName;
    title: string;
    children?: Snippet;
    /** The buttons, which are as wide as the screen. */
    actions?: Snippet;
  };
  const { icon, title, children, actions }: Props = $props();
</script>

<!-- A whole screen that says one thing, such as that the phone was signed out. -->
<Screen>
  <div class="message">
    <span class="sign"><Icon name={icon} /></span>
    <h1 tabindex="-1">{title}</h1>
    {@render children?.()}
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</Screen>

<style>
  .message {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    margin-block-start: auto;
    text-align: center;
  }

  .sign {
    display: grid;
    place-items: center;
    width: 64px;
    height: 64px;
    border-radius: 50%;
    background: var(--tint);
    color: var(--accent);
  }

  h1:focus-visible {
    outline: none;
  }

  .message > :global(p) {
    max-width: 24em;
    margin: 0;
  }

  .actions {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    margin-block: var(--space-4) auto;
  }

  .actions > :global(p) {
    margin: 0;
    color: var(--text2);
    text-align: center;
  }
</style>
